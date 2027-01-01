import asyncio
import os
import re
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from typing import Awaitable, Callable, Dict, List

try:
    import numpy as np
except ImportError:
    np = None

try:
    from faster_whisper import WhisperModel
    WHISPER_AVAILABLE = True
except ImportError:
    WhisperModel = None
    WHISPER_AVAILABLE = False

SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2
BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_SAMPLE
FRAME_MS = 30
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000
FRAME_BYTES = FRAME_SAMPLES * BYTES_PER_SAMPLE

_model_instance = None
_model_lock = threading.Lock()
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="whisper-worker")
_job_queue = None
_worker_task = None
_worker_loop = None


def whisper_config():
    return {
        "model_size": os.getenv("WHISPER_MODEL_SIZE") or os.getenv("WHISPER_MODEL") or "small",
        "device": os.getenv("WHISPER_DEVICE", "cpu"),
        "compute_type": os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
        "beam_size": int(os.getenv("WHISPER_BEAM_SIZE", "5")),
        "cpu_threads": int(os.getenv("WHISPER_CPU_THREADS", "4")),
        "language": (os.getenv("WHISPER_LANGUAGE", "") or "").strip() or None,
        "task": "transcribe",
    }


def get_whisper_model():
    global _model_instance
    if _model_instance is None and WHISPER_AVAILABLE:
        with _model_lock:
            if _model_instance is None:
                cfg = whisper_config()
                _model_instance = WhisperModel(
                    cfg["model_size"],
                    device=cfg["device"],
                    compute_type=cfg["compute_type"],
                    cpu_threads=cfg["cpu_threads"],
                )
    return _model_instance


HALLUCINATION_PHRASES = {
    "thank you",
    "thanks for watching",
    "thank you for watching",
    "please subscribe",
    "subscribe to my channel",
    "like and subscribe",
    "see you in the next video",
    "music",
    "applause",
    "silence",
    "you",
    "bye",
    "goodbye",
    "धन्यवाद",
    "शुक्रिया",
}


def _normalize_text(text):
    cleaned = re.sub(r"[^\w\s\u0900-\u097F]", " ", (text or "").lower())
    return re.sub(r"\s+", " ", cleaned).strip()


def _is_repetition_loop(text):
    words = _normalize_text(text).split()
    if len(words) >= 6:
        counts = {}
        for word in words:
            counts[word] = counts.get(word, 0) + 1
        if max(counts.values()) / len(words) > 0.6:
            return True
    for size in (1, 2, 3, 4):
        if len(words) >= size * 3:
            chunks = [tuple(words[i:i + size]) for i in range(0, len(words) - size + 1, size)]
            run = 1
            for prev, cur in zip(chunks, chunks[1:]):
                run = run + 1 if cur == prev else 1
                if run >= 3:
                    return True
    return False


_DISALLOWED_SCRIPT_RE = re.compile(
    r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u1100-\u11FF]"
)


def is_hallucination(segment):
    text = (segment.get("text") or "").strip()
    if not text:
        return True
    if _DISALLOWED_SCRIPT_RE.search(text):
        return True
    normalized = _normalize_text(text)
    if not normalized:
        return True
    if normalized.startswith("[") or normalized in ("inaudible", "unintelligible"):
        return True
    no_speech = segment.get("no_speech_prob")
    avg_logprob = segment.get("avg_logprob")
    compression = segment.get("compression_ratio")
    if compression is not None and float(compression) > 2.4:
        return True
    if _is_repetition_loop(text):
        return True
    if no_speech is not None and float(no_speech) > 0.6:
        return True
    if avg_logprob is not None and float(avg_logprob) < -1.0:
        return True
    if normalized in HALLUCINATION_PHRASES:
        if no_speech is None and avg_logprob is None:
            return False
        if (no_speech is not None and float(no_speech) > 0.4) or (
            avg_logprob is not None and float(avg_logprob) < -0.8
        ):
            return True
    return False


def filter_segments(segments):
    return [seg for seg in segments if not is_hallucination(seg)]


class UtteranceSegmenter:
    def __init__(
        self,
        rms_threshold=None,
        silence_ms=None,
        min_utterance_ms=None,
        max_utterance_ms=None,
        preroll_ms=None,
    ):
        self.rms_threshold = float(
            rms_threshold if rms_threshold is not None else os.getenv("VAD_RMS_THRESHOLD", "0.018")
        )
        self.silence_frames = max(1, int((silence_ms or int(os.getenv("VAD_SILENCE_MS", "700"))) / FRAME_MS))
        self.min_frames = max(1, int((min_utterance_ms or int(os.getenv("VAD_MIN_UTTERANCE_MS", "350"))) / FRAME_MS))
        self.max_frames = max(self.min_frames, int((max_utterance_ms or int(os.getenv("VAD_MAX_UTTERANCE_MS", "15000"))) / FRAME_MS))
        self.preroll_frames = max(0, int((preroll_ms if preroll_ms is not None else int(os.getenv("VAD_PREROLL_MS", "300"))) / FRAME_MS))
        self._carry = b""
        self._preroll = deque(maxlen=self.preroll_frames)
        self._current = []
        self._current_start_frame = None
        self._silence_run = 0
        self._speech_frames = 0
        self.frames_seen = 0
        self.dropped_short = 0

    @property
    def stream_seconds(self):
        return self.frames_seen * FRAME_MS / 1000.0

    def _frame_rms(self, frame):
        if np is not None:
            samples = np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
            return float(np.sqrt(np.mean(samples * samples))) if len(samples) else 0.0
        total = 0.0
        count = len(frame) // 2
        for i in range(count):
            value = int.from_bytes(frame[i * 2:i * 2 + 2], "little", signed=True) / 32768.0
            total += value * value
        return (total / count) ** 0.5 if count else 0.0

    def _emit(self, out):
        if self._current and self._speech_frames >= self.min_frames:
            pcm = b"".join(self._current)
            start_s = self._current_start_frame * FRAME_MS / 1000.0
            end_s = start_s + len(pcm) / BYTES_PER_SECOND
            out.append({"pcm": pcm, "start_s": round(start_s, 3), "end_s": round(end_s, 3)})
        elif self._current:
            self.dropped_short += 1
        self._current = []
        self._current_start_frame = None
        self._silence_run = 0
        self._speech_frames = 0

    def feed(self, pcm_bytes):
        out = []
        data = self._carry + (pcm_bytes or b"")
        usable = len(data) - (len(data) % FRAME_BYTES)
        self._carry = data[usable:]
        for offset in range(0, usable, FRAME_BYTES):
            frame = data[offset:offset + FRAME_BYTES]
            frame_index = self.frames_seen
            self.frames_seen += 1
            is_speech = self._frame_rms(frame) >= self.rms_threshold
            if not self._current:
                if is_speech:
                    preroll = list(self._preroll)
                    self._current = preroll + [frame]
                    self._current_start_frame = frame_index - len(preroll)
                    self._speech_frames = 1
                    self._silence_run = 0
                    self._preroll.clear()
                else:
                    self._preroll.append(frame)
                continue
            self._current.append(frame)
            if is_speech:
                self._speech_frames += 1
                self._silence_run = 0
            else:
                self._silence_run += 1
            if self._silence_run >= self.silence_frames:
                trailing = self.silence_frames
                if trailing:
                    self._current = self._current[:-trailing]
                self._emit(out)
                self._preroll.clear()
            elif len(self._current) >= self.max_frames:
                self._emit(out)
        return out

    def feed_silence(self, byte_count):
        frames = int(byte_count) // FRAME_BYTES
        if frames <= 0:
            return []
        return self.feed(b"\x00" * frames * FRAME_BYTES)

    def flush(self):
        out = []
        if self._carry:
            padded = self._carry + b"\x00" * (FRAME_BYTES - len(self._carry))
            self._carry = b""
            out.extend(self.feed(padded))
        if self._current:
            while self._current and self._silence_run > 0:
                self._current.pop()
                self._silence_run -= 1
            self._emit(out)
        return out


def transcribe_utterance_sync(pcm_bytes, utterance_start_s):
    model = get_whisper_model()
    if model is None or np is None:
        return [], "unknown", 0.0
    started = time.perf_counter()
    audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    rms = float(np.sqrt(np.mean(audio * audio))) if len(audio) else 0.0
    if len(audio) == 0 or float(np.max(np.abs(audio))) < 0.01 or rms < 0.008:
        return [], "silent", 0.0
    cfg = whisper_config()
    duration_s = len(pcm_bytes) / BYTES_PER_SECOND
    segments_iter, info = model.transcribe(
        audio,
        task="transcribe",
        language=cfg["language"],
        beam_size=cfg["beam_size"],
        temperature=0.0,
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 200},
        without_timestamps=False,
    )
    raw = []
    for seg in segments_iter:
        text = (seg.text or "").strip()
        if not text:
            continue
        rel_start = max(0.0, min(duration_s, float(seg.start)))
        rel_end = max(rel_start, min(duration_s, float(seg.end)))
        raw.append({
            "text": text,
            "offset_start": round(utterance_start_s + rel_start, 3),
            "offset_end": round(utterance_start_s + rel_end, 3),
            "no_speech_prob": float(getattr(seg, "no_speech_prob", 0.0) or 0.0),
            "avg_logprob": float(getattr(seg, "avg_logprob", 0.0) or 0.0),
            "compression_ratio": float(getattr(seg, "compression_ratio", 0.0) or 0.0),
        })
    kept = []
    for seg in filter_segments(raw):
        kept.append({
            "text": seg["text"],
            "offset_start": seg["offset_start"],
            "offset_end": seg["offset_end"],
        })
    language = (getattr(info, "language", "") or "auto").lower()
    lang_prob = float(getattr(info, "language_probability", 1.0) or 1.0)
    allowed_env = os.getenv("WHISPER_ALLOWED_LANGUAGES", "en,hi")
    allowed = {code.strip().lower() for code in allowed_env.split(",") if code.strip()}
    if allowed and language not in allowed:
        return [], language, round((time.perf_counter() - started) * 1000, 1)
    if lang_prob < 0.5:
        return [], language, round((time.perf_counter() - started) * 1000, 1)
    return kept, language, round((time.perf_counter() - started) * 1000, 1)


async def _shared_worker():
    global _job_queue
    loop = asyncio.get_running_loop()
    while True:
        job = await _job_queue.get()
        try:
            if job["transcribe_fn"] is not None:
                result = job["transcribe_fn"](job["pcm"], job["start_s"])
                if asyncio.iscoroutine(result):
                    segments, language = await result
                    latency = 0.0
                elif len(result) == 3:
                    segments, language, latency = result
                else:
                    segments, language = result
                    latency = 0.0
            else:
                segments, language, latency = await loop.run_in_executor(
                    _executor, transcribe_utterance_sync, job["pcm"], job["start_s"]
                )
            job["owner"].last_latency_ms = latency
            segments = filter_segments([
                dict(seg) if isinstance(seg, dict) else seg for seg in (segments or [])
            ])
            if segments:
                await job["owner"].on_segments(segments, language)
        except Exception as exc:
            await job["owner"].on_error(f"Whisper transcription error: {exc}")
        finally:
            job["owner"]._job_done()
            _job_queue.task_done()


def _ensure_worker():
    global _job_queue, _worker_task, _worker_loop
    loop = asyncio.get_running_loop()
    if _job_queue is None or _worker_loop is not loop or _worker_task is None or _worker_task.done():
        _job_queue = asyncio.Queue(maxsize=int(os.getenv("WHISPER_JOB_QUEUE_SIZE", "64")))
        _worker_loop = loop
        _worker_task = asyncio.create_task(_shared_worker())
    return _job_queue


class LiveWhisperTranscriber:
    def __init__(
        self,
        on_segments: Callable[[List[Dict], str], Awaitable[None]],
        on_status: Callable[[str], Awaitable[None]],
        on_error: Callable[[str], Awaitable[None]],
        source="tab",
        transcribe_fn=None,
        segmenter=None,
    ):
        self.on_segments = on_segments
        self.on_status = on_status
        self.on_error = on_error
        self.source = source
        self.transcribe_fn = transcribe_fn
        self.segmenter = segmenter or UtteranceSegmenter()
        self._stop_event = asyncio.Event()
        self._audio_queue = asyncio.Queue(maxsize=int(os.getenv("WHISPER_AUDIO_QUEUE_SIZE", "256")))
        self._pending_jobs = 0
        self._pending_zero = None
        self._dropped_bytes = 0
        self.last_latency_ms = None
        self.dropped_chunks = 0
        self.utterances_queued = 0

    def enqueue_audio(self, pcm_bytes):
        if self._stop_event.is_set() or not pcm_bytes:
            return False
        if self._audio_queue.full():
            try:
                dropped = self._audio_queue.get_nowait()
                if dropped:
                    self.dropped_chunks += 1
                    self._dropped_bytes += len(dropped)
            except asyncio.QueueEmpty:
                pass
        try:
            self._audio_queue.put_nowait(pcm_bytes)
            return True
        except asyncio.QueueFull:
            self.dropped_chunks += 1
            self._dropped_bytes += len(pcm_bytes)
            return False

    async def flush(self):
        try:
            self._audio_queue.put_nowait(b"")
        except asyncio.QueueFull:
            pass

    async def stop(self):
        if self._stop_event.is_set():
            return
        self._stop_event.set()
        while True:
            try:
                self._audio_queue.put_nowait(None)
                break
            except asyncio.QueueFull:
                try:
                    dropped = self._audio_queue.get_nowait()
                    if dropped:
                        self.dropped_chunks += 1
                        self._dropped_bytes += len(dropped)
                except asyncio.QueueEmpty:
                    break

    def _job_done(self):
        self._pending_jobs = max(0, self._pending_jobs - 1)
        if self._pending_jobs == 0 and self._pending_zero is not None:
            self._pending_zero.set()

    async def _queue_utterances(self, utterances):
        queue = _ensure_worker()
        for utterance in utterances:
            self._pending_jobs += 1
            self.utterances_queued += 1
            await queue.put({
                "owner": self,
                "pcm": utterance["pcm"],
                "start_s": utterance["start_s"],
                "transcribe_fn": self.transcribe_fn,
            })

    async def _wait_pending(self):
        if self._pending_jobs == 0:
            return
        self._pending_zero = asyncio.Event()
        if self._pending_jobs == 0:
            return
        await self._pending_zero.wait()

    async def run(self):
        if self.transcribe_fn is None and not WHISPER_AVAILABLE:
            await self.on_status("unavailable")
            await self.on_error("faster-whisper is not installed.")
            return
        try:
            await self.on_status("connecting")
            _ensure_worker()
            if self.transcribe_fn is None:
                loop = asyncio.get_running_loop()
                await loop.run_in_executor(_executor, get_whisper_model)
            await self.on_status("active")
            while True:
                chunk = await self._audio_queue.get()
                if self._dropped_bytes:
                    dropped = self._dropped_bytes
                    self._dropped_bytes = 0
                    await self._queue_utterances(self.segmenter.feed_silence(dropped))
                if chunk is None:
                    break
                if chunk == b"":
                    await self._queue_utterances(self.segmenter.flush())
                    continue
                await self._queue_utterances(self.segmenter.feed(chunk))
            await self._queue_utterances(self.segmenter.flush())
            await self._wait_pending()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await self.on_status("error")
            await self.on_error(f"Whisper live error: {exc}")
        finally:
            await self.on_status("stopped")
