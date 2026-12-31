import asyncio
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Awaitable, Callable, Dict, List

try:
    import numpy as np
except ImportError:
    np = None

try:
    import torch
    from pyannote.audio import Pipeline
    PYANNOTE_AVAILABLE = True
except ImportError:
    torch = None
    Pipeline = None
    PYANNOTE_AVAILABLE = False

SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2
BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_SAMPLE

_pipeline_instance = None
_pipeline_lock = threading.Lock()
_diarizer_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pyannote-worker")


def diarization_config():
    return {
        "model": os.getenv("PYANNOTE_MODEL", "pyannote/speaker-diarization-community-1"),
        "device": os.getenv("PYANNOTE_DEVICE", "cpu"),
        "hf_token_configured": bool((os.getenv("HF_TOKEN") or "").strip()),
        "available": PYANNOTE_AVAILABLE,
    }


def _format_speaker_label(raw_label):
    if raw_label and raw_label.startswith("SPEAKER_"):
        try:
            return f"Speaker {int(raw_label.split('_', 1)[1]) + 1}"
        except ValueError:
            pass
    return raw_label or "UNKNOWN"


def get_pyannote_pipeline():
    global _pipeline_instance
    if _pipeline_instance is None and PYANNOTE_AVAILABLE:
        with _pipeline_lock:
            if _pipeline_instance is None:
                token = (os.getenv("HF_TOKEN") or "").strip()
                if not token:
                    return None
                cfg = diarization_config()
                try:
                    _pipeline_instance = Pipeline.from_pretrained(cfg["model"], token=token)
                except TypeError:
                    _pipeline_instance = Pipeline.from_pretrained(cfg["model"], use_auth_token=token)
                _pipeline_instance.to(torch.device(cfg["device"]))
    return _pipeline_instance


def match_turns(turns, start_s, end_s):
    seg_dur = max(0.001, end_s - start_s)
    best_speaker = "UNKNOWN"
    best_overlap = 0.0
    for turn in turns or []:
        overlap = min(end_s, turn["end_time"]) - max(start_s, turn["start_time"])
        if overlap > best_overlap:
            best_overlap = overlap
            best_speaker = turn["speaker_id"]
    confidence = round(min(1.0, best_overlap / seg_dur), 3)
    if best_overlap < 0.2 or confidence < 0.15:
        return "UNKNOWN", 0.0
    return best_speaker, confidence


class PyannoteLiveDiarizer:
    def __init__(
        self,
        on_diarization: Callable[[List[Dict]], Awaitable[None]],
        on_status: Callable[[str], Awaitable[None]],
        on_error: Callable[[str], Awaitable[None]],
        pipeline=None,
    ):
        self.on_diarization = on_diarization
        self.on_status = on_status
        self.on_error = on_error
        self._injected_pipeline = pipeline
        self._stop_event = asyncio.Event()
        self.turns = []
        self.last_latency_ms = None
        self.dropped_chunks = 0
        self.bytes_seen = 0
        self.status = "waiting"

    @property
    def hf_token_configured(self):
        return bool((os.getenv("HF_TOKEN") or "").strip())

    def enqueue_audio(self, pcm_bytes):
        if pcm_bytes:
            self.bytes_seen += len(pcm_bytes)

    async def stop(self):
        self._stop_event.set()

    def _pipeline(self):
        if self._injected_pipeline is not None:
            return self._injected_pipeline
        return get_pyannote_pipeline()

    def _turns_from_annotation(self, annotation, offset_s=0.0, status="final"):
        turns = []
        for turn, _track, speaker in annotation.itertracks(yield_label=True):
            turns.append({
                "speaker_id": _format_speaker_label(speaker),
                "start_time": round(offset_s + float(turn.start), 3),
                "end_time": round(offset_s + float(turn.end), 3),
                "status": status,
            })
        turns.sort(key=lambda t: t["start_time"])
        return turns

    def diarize_pcm_sync(self, pcm_bytes, offset_s=0.0):
        pipeline = self._pipeline()
        if pipeline is None or np is None or torch is None:
            if pipeline is None:
                return []
        if len(pcm_bytes) < BYTES_PER_SECOND:
            return []
        if self._injected_pipeline is not None and torch is None:
            audio_input = {"pcm": pcm_bytes, "sample_rate": SAMPLE_RATE}
            diarization = pipeline(audio_input)
            annotation = getattr(diarization, "speaker_diarization", diarization)
            return self._turns_from_annotation(annotation, offset_s)
        audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        waveform = torch.from_numpy(audio).unsqueeze(0)
        started = time.perf_counter()
        diarization = pipeline({"waveform": waveform, "sample_rate": SAMPLE_RATE})
        self.last_latency_ms = round((time.perf_counter() - started) * 1000, 1)
        annotation = getattr(diarization, "speaker_diarization", diarization)
        return self._turns_from_annotation(annotation, offset_s)

    def diarize_full_recording_sync(self, pcm_path):
        if not pcm_path or not os.path.exists(pcm_path):
            return []
        if os.path.getsize(pcm_path) < BYTES_PER_SECOND:
            return []
        if self._pipeline() is None:
            return []
        with open(pcm_path, "rb") as handle:
            pcm_bytes = handle.read()
        turns = self.diarize_pcm_sync(pcm_bytes, 0.0)
        if turns:
            self.turns = turns
        return turns

    def match_speaker(self, start_s, end_s):
        return match_turns(self.turns, start_s, end_s)

    async def run_final_pass(self, pcm_path):
        if not PYANNOTE_AVAILABLE and self._injected_pipeline is None:
            self.status = "unavailable"
            await self.on_status("unavailable")
            return []
        if not self.hf_token_configured and self._injected_pipeline is None:
            self.status = "missing_hf_token"
            await self.on_status("missing_hf_token")
            return []
        loop = asyncio.get_running_loop()
        try:
            await self.on_status("running_final")
            turns = await loop.run_in_executor(
                _diarizer_executor, self.diarize_full_recording_sync, pcm_path
            )
        except Exception as exc:
            self.status = "error"
            await self.on_status("error")
            await self.on_error(f"Final diarization failed (transcript preserved): {exc}")
            return []
        if turns:
            self.status = "completed"
            await self.on_diarization(turns)
            await self.on_status("completed")
        else:
            self.status = "no_turns"
            await self.on_status("no_turns")
        return turns

    async def run(self):
        if not PYANNOTE_AVAILABLE and self._injected_pipeline is None:
            self.status = "unavailable"
            await self.on_status("unavailable")
            await self.on_error(
                "pyannote.audio / torch is not installed; remote speakers stay UNKNOWN "
                "until a speaker is mapped manually."
            )
            return
        if not self.hf_token_configured and self._injected_pipeline is None:
            self.status = "missing_hf_token"
            await self.on_status("missing_hf_token")
            await self.on_error(
                "HF_TOKEN is not configured; remote speakers stay UNKNOWN "
                "until a speaker is mapped manually."
            )
            return
        self.status = "ready"
        await self.on_status("ready")
        await self._stop_event.wait()
        self.status = "stopped"
