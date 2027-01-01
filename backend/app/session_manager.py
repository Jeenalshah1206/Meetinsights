import asyncio
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Set

from .database import ensure_indexes, get_collection
from .diarizer import PyannoteLiveDiarizer
from .nlp_attribution import extract_attribution
from .speaker_identity import resolve_speaker_identity
from .translator import translate_text_sync
from .whisper_live import LiveWhisperTranscriber

RECORDINGS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "recordings"))
os.makedirs(RECORDINGS_DIR, exist_ok=True)
SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2
BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_SAMPLE


def extract_meet_code(value):
    if not value:
        return None
    match = re.search(r"meet\.google\.com/([a-z]{3}-[a-z]{4}-[a-z]{3})", str(value))
    if match:
        return match.group(1)
    match = re.fullmatch(r"[a-z]{3}-[a-z]{4}-[a-z]{3}", str(value).strip())
    return str(value).strip() if match else None


def normalize_participants(participants):
    normalized = []
    for person in participants or []:
        if isinstance(person, str):
            person = {"display_name": person}
        if not isinstance(person, dict):
            continue
        name = (
            person.get("display_name")
            or person.get("participant_name")
            or person.get("name")
            or ""
        ).strip()
        if not name and not person.get("email"):
            continue
        normalized.append({
            "display_name": name or person.get("email"),
            "participant_id": person.get("participant_id") or person.get("email") or name,
            "email": person.get("email") or "",
            "first_join_time": person.get("first_join_time") or person.get("joinTime"),
            "last_leave_time": person.get("last_leave_time") or person.get("leaveTime"),
        })
    return normalized


def merge_participants(existing, incoming):
    """Merge participant rosters by stable participant_id or email; never merge by display_name alone."""
    merged = {}
    order = []
    anon_idx = 0
    for source_list in (existing or [], incoming or []):
        for raw in source_list:
            if isinstance(raw, str):
                raw = {"display_name": raw}
            if not isinstance(raw, dict):
                continue
            name = (
                raw.get("display_name")
                or raw.get("participant_name")
                or raw.get("name")
                or ""
            ).strip()
            email = (raw.get("email") or "").strip()
            pid = (raw.get("participant_id") or "").strip()
            if not name and not email and not pid:
                continue
            person = {
                "display_name": name or email,
                "participant_id": pid or email or name,
                "email": email,
                "first_join_time": raw.get("first_join_time") or raw.get("joinTime"),
                "last_leave_time": raw.get("last_leave_time") or raw.get("leaveTime"),
            }
            if pid:
                key = f"id:{pid}"
            elif email:
                key = f"email:{email.lower()}"
            else:
                key = f"anon:{anon_idx}"
                anon_idx += 1
            if key not in merged:
                merged[key] = dict(person)
                order.append(key)
                continue
            current = merged[key]
            if person.get("display_name") and (not current.get("display_name") or current["display_name"] == current.get("email")):
                current["display_name"] = person["display_name"]
            if person.get("email") and not current.get("email"):
                current["email"] = person["email"]
            cur_join = current.get("first_join_time")
            new_join = person.get("first_join_time")
            if new_join and (not cur_join or str(new_join) < str(cur_join)):
                current["first_join_time"] = new_join
            cur_leave = current.get("last_leave_time")
            new_leave = person.get("last_leave_time")
            if new_leave and (not cur_leave or str(new_leave) > str(cur_leave)):
                current["last_leave_time"] = new_leave
    return [merged[k] for k in order]


def _tokens(text):
    cleaned = re.sub(r"[^\w\s\u0900-\u097F]", " ", (text or "").lower())
    return set(cleaned.split())


def texts_are_echo(first, second):
    first_tokens = _tokens(first)
    second_tokens = _tokens(second)
    if len(first_tokens) < 2 or len(second_tokens) < 2:
        return bool(first_tokens) and first_tokens == second_tokens
    overlap = len(first_tokens & second_tokens)
    jaccard = overlap / len(first_tokens | second_tokens)
    containment = overlap / min(len(first_tokens), len(second_tokens))
    return jaccard >= 0.7 or containment >= 0.85


class RecordingSession:
    def __init__(
        self,
        session_id,
        recording_id,
        user_id,
        meeting_id,
        meet_url="",
        output_language="original",
        participants=None,
        local_user=None,
        meeting_aliases=None,
        transcribe_fn=None,
        diarizer_pipeline=None,
    ):
        self.session_id = session_id
        self.recording_id = recording_id
        self.user_id = user_id
        self.meeting_id = meeting_id
        self.meet_url = meet_url or ""
        self.output_language = output_language or "original"
        self.participants = normalize_participants(participants)
        self.local_user = local_user or {}
        aliases = []
        for alias in list(meeting_aliases or []) + [meeting_id, extract_meet_code(meet_url), extract_meet_code(meeting_id)]:
            if alias and str(alias) not in aliases:
                aliases.append(str(alias))
        self.meeting_aliases = aliases
        self.transcribe_fn = transcribe_fn
        self.diarizer_pipeline = diarizer_pipeline
        self.status = "initialized"
        self.transcription_status = "waiting"
        self.mic_transcription_status = "waiting"
        self.diarization_status = "waiting"
        self.persistence_status = "waiting"
        self.start_time = datetime.now(timezone.utc)
        self.end_time = None
        self.file_path = os.path.join(RECORDINGS_DIR, f"{session_id}.pcm")
        self.mic_file_path = os.path.join(RECORDINGS_DIR, f"{session_id}_mic.pcm")
        self._record_queue = asyncio.Queue(maxsize=400)
        self._mic_record_queue = asyncio.Queue(maxsize=400)
        self._record_task = None
        self._mic_record_task = None
        self.bytes_recorded = 0
        self.mic_bytes_recorded = 0
        self.dropped_record_chunks = 0
        self.dropped_mic_chunks = 0
        self._transcriber = None
        self._transcriber_task = None
        self._mic_transcriber = None
        self._mic_transcriber_task = None
        self._diarizer = None
        self._diarizer_task = None
        self._segment_counter = 0
        self._segments = []
        self._speaker_stats = {}
        self._manual_mappings = {}
        self.echo_dropped = 0

    def _meeting_filter(self):
        return {"$or": [{"meeting_id": self.meeting_id}, {"meeting_aliases": self.meeting_id}]}

    async def start(self):
        self.status = "recording"
        await ensure_indexes()
        await self._load_manual_mappings()
        await self._persist_session()
        self._record_task = asyncio.create_task(
            self._record_worker(self._record_queue, self.file_path, is_mic=False)
        )
        self._mic_record_task = asyncio.create_task(
            self._record_worker(self._mic_record_queue, self.mic_file_path, is_mic=True)
        )
        self._transcriber = LiveWhisperTranscriber(
            on_segments=self._handle_tab_segments,
            on_status=self._handle_tx_status,
            on_error=self._handle_error,
            source="tab",
            transcribe_fn=self.transcribe_fn,
        )
        self._transcriber_task = asyncio.create_task(self._transcriber.run())
        self._mic_transcriber = LiveWhisperTranscriber(
            on_segments=self._handle_mic_segments,
            on_status=self._handle_mic_tx_status,
            on_error=self._handle_error,
            source="mic",
            transcribe_fn=self.transcribe_fn,
        )
        self._mic_transcriber_task = asyncio.create_task(self._mic_transcriber.run())
        self._diarizer = PyannoteLiveDiarizer(
            on_diarization=self._handle_diarization,
            on_status=self._handle_diarization_status,
            on_error=self._handle_error,
            pipeline=self.diarizer_pipeline,
        )
        self._diarizer_task = asyncio.create_task(self._diarizer.run())
        await self._register_speaker("LOCAL_USER", source="mic")
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {
                "type": "recording.started",
                "session_id": self.session_id,
                "recording_id": self.recording_id,
                "meeting_id": self.meeting_id,
                "meeting_aliases": self.meeting_aliases,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            },
            aliases=self.meeting_aliases,
        )

    async def _load_manual_mappings(self):
        try:
            docs = await get_collection("speaker_mappings").find(
                {"user_id": self.user_id, **self._meeting_filter()}, {"_id": 0}
            ).to_list(length=None)
            self._manual_mappings = {doc["speaker_id"]: doc for doc in docs if doc.get("speaker_id")}
        except Exception as exc:
            self.persistence_status = f"error: {type(exc).__name__}"
            await self._handle_error(f"Could not load speaker mappings: {exc}")

    async def _record_worker(self, queue, path, is_mic=False):
        handle = None
        try:
            while True:
                chunk = await queue.get()
                if chunk is None:
                    break
                if handle is None:
                    handle = open(path, "ab")
                handle.write(chunk)
                if is_mic:
                    self.mic_bytes_recorded += len(chunk)
                else:
                    self.bytes_recorded += len(chunk)
            if handle is not None:
                handle.flush()
        finally:
            if handle is not None:
                handle.close()

    def _enqueue_record(self, queue, pcm_bytes, is_mic):
        if queue.full():
            try:
                queue.get_nowait()
                if is_mic:
                    self.dropped_mic_chunks += 1
                else:
                    self.dropped_record_chunks += 1
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(pcm_bytes)
        except asyncio.QueueFull:
            if is_mic:
                self.dropped_mic_chunks += 1
            else:
                self.dropped_record_chunks += 1

    async def handle_audio_chunk(self, pcm_bytes, source="tab"):
        if self.status != "recording" or not pcm_bytes:
            return
        if source == "mic":
            self._enqueue_record(self._mic_record_queue, pcm_bytes, is_mic=True)
            if self._mic_transcriber:
                self._mic_transcriber.enqueue_audio(pcm_bytes)
            return
        self._enqueue_record(self._record_queue, pcm_bytes, is_mic=False)
        if self._transcriber:
            self._transcriber.enqueue_audio(pcm_bytes)
        if self._diarizer:
            self._diarizer.enqueue_audio(pcm_bytes)

    async def flush_source(self, source):
        transcriber = self._mic_transcriber if source == "mic" else self._transcriber
        if transcriber:
            await transcriber.flush()

    async def stop(self):
        if self.status in ("stopped", "stopping"):
            return
        self.status = "stopping"
        self.end_time = datetime.now(timezone.utc)
        for transcriber in (self._transcriber, self._mic_transcriber):
            if transcriber:
                await transcriber.stop()
        for task in (self._transcriber_task, self._mic_transcriber_task):
            if task:
                try:
                    await asyncio.wait_for(task, timeout=30.0)
                except (asyncio.TimeoutError, asyncio.CancelledError):
                    task.cancel()
        await self._record_queue.put(None)
        await self._mic_record_queue.put(None)
        for task in (self._record_task, self._mic_record_task):
            if task:
                try:
                    await asyncio.wait_for(task, timeout=10.0)
                except (asyncio.TimeoutError, asyncio.CancelledError):
                    task.cancel()
        if self._diarizer:
            await self._diarizer.stop()
        if self._diarizer_task:
            try:
                await asyncio.wait_for(self._diarizer_task, timeout=5.0)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                self._diarizer_task.cancel()
        if self._diarizer and self.bytes_recorded >= BYTES_PER_SECOND:
            await self._diarizer.run_final_pass(self.file_path)
        self.status = "stopped"
        await self._persist_recording()
        await self._persist_session()
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {
                "type": "recording.stopped",
                "session_id": self.session_id,
                "recording_id": self.recording_id,
                "meeting_id": self.meeting_id,
                "meeting_aliases": self.meeting_aliases,
                "bytes_recorded": self.bytes_recorded,
                "mic_bytes_recorded": self.mic_bytes_recorded,
                "dropped_record_chunks": self.dropped_record_chunks,
                "echo_dropped": self.echo_dropped,
                "diarization_status": self.diarization_status,
                "timestamp": self.end_time.isoformat(),
            },
            aliases=self.meeting_aliases,
        )

    async def _handle_tab_segments(self, segments, language="auto"):
        for seg in segments:
            await self._handle_transcript(
                seg["text"], True, language, source="tab",
                offset_start=seg.get("offset_start"), offset_end=seg.get("offset_end"),
            )

    async def _handle_mic_segments(self, segments, language="auto"):
        for seg in segments:
            await self._handle_transcript(
                seg["text"], True, language, source="mic",
                offset_start=seg.get("offset_start"), offset_end=seg.get("offset_end"),
            )

    def _is_echo(self, text, source, offset_start):
        for seg in self._segments:
            if seg.get("source") == source:
                continue
            if abs(float(seg.get("offset_start") or 0) - offset_start) <= 5.0 and texts_are_echo(text, seg.get("text", "")):
                return True
        return False

    async def _register_speaker(self, speaker_id, source="tab", duration=0.0, offset=0.0):
        stat = self._speaker_stats.setdefault(speaker_id, {
            "speaker_id": speaker_id,
            "meeting_id": self.meeting_id,
            "meeting_aliases": self.meeting_aliases,
            "user_id": self.user_id,
            "source": source,
            "first_seen": offset,
            "last_seen": offset,
            "total_speaking_duration": 0.0,
            "segment_count": 0,
        })
        stat["first_seen"] = min(stat["first_seen"], offset)
        stat["last_seen"] = max(stat["last_seen"], offset)
        stat["total_speaking_duration"] = round(stat["total_speaking_duration"] + max(0.0, duration), 3)
        mapping = self._manual_mappings.get(speaker_id)
        if mapping:
            stat["participant_id"] = mapping.get("participant_id")
            stat["participant_name"] = mapping.get("participant_name")
            stat["identity_status"] = "CONFIRMED"
            stat["identity_confidence"] = 1.0
        elif speaker_id == "LOCAL_USER":
            identity = resolve_speaker_identity(speaker_id, "mic", participants=self.participants, authenticated_user=self.local_user)
            stat["participant_id"] = identity["participant_id"]
            stat["participant_name"] = identity["participant_name"]
            stat["identity_status"] = "CONFIRMED"
            stat["identity_confidence"] = 1.0
        else:
            stat.setdefault("participant_id", None)
            stat.setdefault("participant_name", None)
            stat.setdefault("identity_status", "UNKNOWN")
            stat.setdefault("identity_confidence", 0.0)
        try:
            await get_collection("speakers").update_one(
                {"meeting_id": self.meeting_id, "user_id": self.user_id, "speaker_id": speaker_id},
                {"$set": dict(stat)},
                upsert=True,
            )
            self.persistence_status = "ok"
        except Exception as exc:
            self.persistence_status = f"error: {type(exc).__name__}"
            await self._handle_error(f"Could not save speaker {speaker_id}: {exc}")
        return stat

    async def _handle_transcript(self, text, is_final, language="auto", source="tab", offset_start=None, offset_end=None):
        text = (text or "").strip()
        if not text:
            return None
        now = datetime.now(timezone.utc)
        if offset_start is None:
            offset_start = max(0.0, (now - self.start_time).total_seconds())
        if offset_end is None:
            offset_end = offset_start + 1.0
        offset_start = round(float(offset_start), 3)
        offset_end = round(max(offset_start, float(offset_end)), 3)
        if is_final and self._is_echo(text, source, offset_start):
            self.echo_dropped += 1
            return None
        if source == "mic":
            speaker_id = "LOCAL_USER"
            diar_conf = 1.0
            diarization_status = "final"
        elif self._diarizer and self._diarizer.turns:
            speaker_id, diar_conf = self._diarizer.match_speaker(offset_start, offset_end)
            diarization_status = "final" if speaker_id != "UNKNOWN" else "unknown"
        else:
            speaker_id, diar_conf = "UNKNOWN", 0.0
            diarization_status = "provisional"
        identity = resolve_speaker_identity(
            speaker_id,
            source,
            segment_start=self.start_time.timestamp() + offset_start,
            segment_end=self.start_time.timestamp() + offset_end,
            participants=self.participants,
            authenticated_user=self.local_user,
            manual_mappings=self._manual_mappings,
        )
        attribution = extract_attribution(
            text=text,
            speaker_id=speaker_id,
            confirmed_speaker_name=identity.get("participant_name"),
            participants=self.participants,
            recent_segments=self._segments[-5:],
            language=language,
        )
        translated_text = None
        if self.output_language in ("en", "hi"):
            try:
                translated_text = await asyncio.wait_for(
                    asyncio.to_thread(translate_text_sync, text, language, self.output_language),
                    timeout=6.0,
                )
            except Exception:
                translated_text = None
        self._segment_counter += 1
        seg_start_dt = self.start_time + timedelta(seconds=offset_start)
        seg_end_dt = self.start_time + timedelta(seconds=offset_end)
        segment = {
            "segment_id": f"{self.session_id}-seg-{self._segment_counter}",
            "id": f"{self.session_id}-seg-{self._segment_counter}",
            "meeting_id": self.meeting_id,
            "meeting_aliases": self.meeting_aliases,
            "session_id": self.session_id,
            "recording_id": self.recording_id,
            "user_id": self.user_id,
            "source": source,
            "audio_source": source,
            "speaker_id": speaker_id,
            "speaker": speaker_id,
            "participant_id": identity["participant_id"],
            "participant_name": identity["participant_name"],
            "diarization_confidence": diar_conf,
            "diarization_status": diarization_status,
            "identity_status": identity["identity_status"],
            "identity_confidence": identity["identity_confidence"],
            "mapping_evidence": identity["mapping_evidence"],
            "addressee": attribution["addressee"],
            "addressee_status": attribution["addressee_status"],
            "addressee_confidence": attribution["addressee_confidence"],
            "recipient": attribution["recipient"],
            "recipient_status": attribution["recipient_status"],
            "recipient_confidence": attribution["recipient_confidence"],
            "mentioned_persons": attribution["mentioned_persons"],
            "attribution_status": attribution["attribution_status"],
            "text": text,
            "original_text": text,
            "translated_text": translated_text,
            "output_language": self.output_language,
            "language": language,
            "status": "final" if is_final else "partial",
            "timestamp": seg_start_dt.strftime("%H:%M:%S"),
            "start_time": seg_start_dt.isoformat(),
            "end_time": seg_end_dt.isoformat(),
            "offset_start": offset_start,
            "offset_end": offset_end,
            "created_at": now.isoformat(),
            "is_final": is_final,
        }
        self._segments.append(segment)
        self._segments.sort(key=lambda item: item["offset_start"])
        if is_final:
            try:
                await get_collection("transcript_segments").update_one(
                    {"segment_id": segment["segment_id"]},
                    {"$set": dict(segment)},
                    upsert=True,
                )
                self.persistence_status = "ok"
            except Exception as exc:
                self.persistence_status = f"error: {type(exc).__name__}"
                await self._handle_error(f"Could not save transcript segment: {exc}")
            stat = await self._register_speaker(
                speaker_id, source=source, duration=offset_end - offset_start, offset=offset_start
            )
            stat["segment_count"] = stat.get("segment_count", 0) + 1
            try:
                await get_collection("speakers").update_one(
                    {"meeting_id": self.meeting_id, "user_id": self.user_id, "speaker_id": speaker_id},
                    {"$set": {"segment_count": stat["segment_count"]}},
                    upsert=True,
                )
            except Exception:
                pass
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {"type": "transcript.final" if is_final else "transcript.partial", "segment": segment},
            aliases=self.meeting_aliases,
        )
        return segment

    async def _handle_diarization(self, turns):
        for turn in turns:
            await self._register_speaker(
                turn["speaker_id"],
                source="tab",
                duration=max(0.0, turn["end_time"] - turn["start_time"]),
                offset=turn["start_time"],
            )
        reconciled = []
        for seg in self._segments:
            if seg.get("source") == "mic" or not self._diarizer:
                continue
            matched, diar_conf = self._diarizer.match_speaker(seg["offset_start"], seg["offset_end"])
            identity = resolve_speaker_identity(
                matched,
                "tab",
                segment_start=self.start_time.timestamp() + seg["offset_start"],
                segment_end=self.start_time.timestamp() + seg["offset_end"],
                participants=self.participants,
                authenticated_user=self.local_user,
                manual_mappings=self._manual_mappings,
            )
            changed = (
                matched != seg["speaker_id"]
                or diar_conf != seg.get("diarization_confidence")
                or identity["participant_name"] != seg.get("participant_name")
            )
            if not changed:
                continue
            seg.update({
                "speaker_id": matched,
                "speaker": matched,
                "diarization_confidence": diar_conf,
                "diarization_status": "final" if matched != "UNKNOWN" else "unknown",
                "participant_id": identity["participant_id"],
                "participant_name": identity["participant_name"],
                "identity_status": identity["identity_status"],
                "identity_confidence": identity["identity_confidence"],
                "mapping_evidence": identity["mapping_evidence"],
            })
            reconciled.append({
                "segment_id": seg["segment_id"],
                "speaker_id": matched,
                "diarization_confidence": diar_conf,
                "participant_id": identity["participant_id"],
                "participant_name": identity["participant_name"],
                "identity_status": identity["identity_status"],
                "identity_confidence": identity["identity_confidence"],
            })
            try:
                await get_collection("transcript_segments").update_one(
                    {"segment_id": seg["segment_id"]},
                    {"$set": {key: seg[key] for key in (
                        "speaker_id", "speaker", "diarization_confidence", "diarization_status",
                        "participant_id", "participant_name", "identity_status",
                        "identity_confidence", "mapping_evidence",
                    )}},
                )
            except Exception as exc:
                self.persistence_status = f"error: {type(exc).__name__}"
                await self._handle_error(f"Could not save diarization update: {exc}")
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {
                "type": "speaker.diarized",
                "meeting_id": self.meeting_id,
                "turns": turns,
                "reconciled": reconciled,
                "speakers": list(self._speaker_stats.values()),
            },
            aliases=self.meeting_aliases,
        )

    async def _handle_tx_status(self, status):
        self.transcription_status = status
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {"type": "transcription.status", "status": status, "source": "tab", "meeting_id": self.meeting_id},
            aliases=self.meeting_aliases,
        )

    async def _handle_mic_tx_status(self, status):
        self.mic_transcription_status = status
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {"type": "transcription.status", "status": status, "source": "mic", "meeting_id": self.meeting_id},
            aliases=self.meeting_aliases,
        )

    async def _handle_diarization_status(self, status):
        self.diarization_status = status
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {"type": "diarization.status", "status": status, "meeting_id": self.meeting_id},
            aliases=self.meeting_aliases,
        )

    async def _handle_error(self, message):
        await session_manager.broadcast_to_meeting(
            self.meeting_id,
            {"type": "error", "message": message, "meeting_id": self.meeting_id},
            aliases=getattr(self, "meeting_aliases", None),
        )

    async def _persist_session(self):
        try:
            await get_collection("recording_sessions").update_one(
                {"session_id": self.session_id},
                {"$set": {
                    "session_id": self.session_id,
                    "recording_id": self.recording_id,
                    "user_id": self.user_id,
                    "meeting_id": self.meeting_id,
                    "meeting_aliases": self.meeting_aliases,
                    "meet_url": self.meet_url,
                    "participants": self.participants,
                    "status": self.status,
                    "start_time": self.start_time.isoformat(),
                    "end_time": self.end_time.isoformat() if self.end_time else None,
                }},
                upsert=True,
            )
            self.persistence_status = "ok"
        except Exception as exc:
            self.persistence_status = f"error: {type(exc).__name__}"
            await self._handle_error(f"Could not save recording session: {exc}")

    async def _persist_recording(self):
        try:
            await get_collection("recordings").update_one(
                {"recording_id": self.recording_id},
                {"$set": {
                    "recording_id": self.recording_id,
                    "session_id": self.session_id,
                    "user_id": self.user_id,
                    "meeting_id": self.meeting_id,
                    "meeting_aliases": self.meeting_aliases,
                    "meet_url": self.meet_url,
                    "file_path": self.file_path if self.bytes_recorded > 0 else None,
                    "mic_file_path": self.mic_file_path if self.mic_bytes_recorded > 0 else None,
                    "file_format": "pcm_s16le_16000_mono",
                    "status": "completed",
                    "start_time": self.start_time.isoformat(),
                    "end_time": self.end_time.isoformat() if self.end_time else None,
                    "duration_seconds": round(self.bytes_recorded / BYTES_PER_SECOND, 2),
                    "mic_duration_seconds": round(self.mic_bytes_recorded / BYTES_PER_SECOND, 2),
                    "bytes_recorded": self.bytes_recorded,
                    "mic_bytes_recorded": self.mic_bytes_recorded,
                    "dropped_record_chunks": self.dropped_record_chunks,
                    "dropped_mic_chunks": self.dropped_mic_chunks,
                    "echo_dropped": self.echo_dropped,
                    "segment_count": len(self._segments),
                }},
                upsert=True,
            )
            self.persistence_status = "ok"
        except Exception as exc:
            self.persistence_status = f"error: {type(exc).__name__}"
            await self._handle_error(f"Could not save recording: {exc}")


class SessionManager:
    def __init__(self):
        self.sessions = {}
        self.meeting_sockets = {}

    def create_session(
        self,
        user_id,
        meeting_id,
        meet_url="",
        output_language="original",
        participants=None,
        local_user=None,
        meeting_aliases=None,
        transcribe_fn=None,
        diarizer_pipeline=None,
    ):
        session_id = str(uuid.uuid4())
        recording_id = str(uuid.uuid4())
        session = RecordingSession(
            session_id, recording_id, user_id, meeting_id, meet_url,
            output_language, participants, local_user, meeting_aliases,
            transcribe_fn, diarizer_pipeline,
        )
        self.sessions[session_id] = session
        return session

    def get_session(self, session_id):
        return self.sessions.get(session_id)

    def register_frontend_ws(self, meeting_id, ws):
        self.meeting_sockets.setdefault(str(meeting_id), set()).add(ws)

    def unregister_frontend_ws(self, meeting_id, ws):
        sockets = self.meeting_sockets.get(str(meeting_id))
        if sockets and ws in sockets:
            sockets.remove(ws)
        for key in list(self.meeting_sockets):
            if ws in self.meeting_sockets[key]:
                self.meeting_sockets[key].remove(ws)

    async def broadcast_to_meeting(self, meeting_id, payload, aliases=None):
        targets = set()
        for key in [str(meeting_id)] + [str(alias) for alias in (aliases or [])]:
            targets.update(self.meeting_sockets.get(key, set()))
        for ws in list(targets):
            try:
                await ws.send_json(payload)
            except Exception:
                self.unregister_frontend_ws(meeting_id, ws)


session_manager = SessionManager()
