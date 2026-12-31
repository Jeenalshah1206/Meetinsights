import json
import os
import time
from datetime import datetime, timezone

try:
    from google import genai
    from google.genai import types
    GENAI_AVAILABLE = True
except ImportError:
    GENAI_AVAILABLE = False

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
MAX_CHARS_PER_CHUNK = 18000

SUMMARY_SYSTEM_PROMPT = """You are MeetInsight AI's meeting analyst.
Generate an accurate, structured JSON summary strictly grounded in the provided finalized transcript.
MANDATORY ACCURACY RULES:
1. Never invent facts, decisions, names, deadlines, or commitments.
2. Do not assign an action item to a participant unless the transcript clearly supports that assignment; otherwise set owner to "Not specified".
3. If a deadline is not explicitly stated, set deadline to "Not specified".
4. Distinguish suggestions from actual final decisions.
5. Preserve disagreements and unresolved questions.
6. Preserve speaker labels as provided (including UNKNOWN) and do not confuse mentioned persons with speakers or addressees.
7. Support Hindi, English, and Hinglish transcripts while preserving original meaning.
Return ONLY valid JSON with this exact schema:
{
  "meeting_title": "string",
  "overview": "string",
  "topics": ["string"],
  "detailed_summary": "string",
  "speaker_contributions": [{"speaker": "string", "summary": "string"}],
  "decisions": ["string"],
  "action_items": [{"item": "string", "owner": "string", "deadline": "string"}],
  "unresolved_questions": ["string"],
  "follow_up_points": ["string"]
}"""


def format_transcript_for_prompt(segments):
    lines = []
    for seg in segments:
        ts = seg.get("timestamp") or seg.get("start_time") or "00:00:00"
        speaker = seg.get("participant_name") or seg.get("speaker_id") or seg.get("speaker") or "UNKNOWN"
        status = seg.get("identity_status") or "UNKNOWN"
        addressee = seg.get("addressee") or "UNKNOWN"
        if isinstance(addressee, list):
            addressee = ", ".join(addressee)
        language = seg.get("language") or "auto"
        text = (seg.get("text") or "").strip()
        if text:
            lines.append(f"[{ts}] {speaker} ({status}, lang={language}, addressed_to={addressee}): {text}")
    return "\n".join(lines)


def chunk_transcript_lines(lines, max_chars=MAX_CHARS_PER_CHUNK):
    chunks = []
    current = []
    current_len = 0
    for line in lines:
        if current and current_len + len(line) + 1 > max_chars:
            chunks.append("\n".join(current))
            current = []
            current_len = 0
        current.append(line)
        current_len += len(line) + 1
    if current:
        chunks.append("\n".join(current))
    return chunks


def _parse_json_response(raw_text):
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:].strip()
    return json.loads(cleaned)


def _is_transient_error(exc):
    message = str(exc)
    if any(code in message for code in ("400", "401", "403", "API_KEY_INVALID")):
        return False
    return any(
        code in message
        for code in ("503", "429", "500", "502", "504", "UNAVAILABLE", "RESOURCE_EXHAUSTED", "Timeout")
    )


def _call_gemini_json(client, model_name, prompt, max_attempts=3):
    last_exc = None
    for attempt in range(max_attempts):
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=SUMMARY_SYSTEM_PROMPT,
                    response_mime_type="application/json",
                    temperature=0.1,
                ),
            )
            return _parse_json_response(response.text)
        except Exception as exc:
            last_exc = exc
            if not _is_transient_error(exc) or attempt == max_attempts - 1:
                raise
            time.sleep(2 ** attempt)
    raise last_exc


def _normalize_summary(meeting_id, result, meeting_title, method, model_used=None):
    topics = result.get("topics") or result.get("key_discussion_points") or []
    questions = result.get("unresolved_questions") or result.get("important_questions") or []
    contributions = []
    for item in result.get("speaker_contributions") or []:
        if isinstance(item, dict):
            speaker = item.get("speaker") or item.get("speaker_id") or "UNKNOWN"
            contributions.append({
                "speaker": speaker,
                "speaker_id": speaker,
                "summary": item.get("summary") or "",
                "segment_count": item.get("segment_count"),
            })
    action_items = []
    for item in result.get("action_items") or []:
        if isinstance(item, dict):
            action_items.append({
                "item": item.get("item") or item.get("text") or "",
                "owner": item.get("owner") or "Not specified",
                "deadline": item.get("deadline") or "Not specified",
            })
        elif item:
            action_items.append({"item": str(item), "owner": "Not specified", "deadline": "Not specified"})
    return {
        "meeting_id": meeting_id,
        "meeting_title": result.get("meeting_title") or meeting_title or meeting_id,
        "overview": result.get("overview", ""),
        "summary": result.get("overview", ""),
        "topics": topics,
        "key_discussion_points": topics,
        "detailed_summary": result.get("detailed_summary", ""),
        "speaker_contributions": contributions,
        "decisions": result.get("decisions", []),
        "action_items": action_items,
        "unresolved_questions": questions,
        "important_questions": questions,
        "follow_up_points": result.get("follow_up_points", []),
        "method": method,
        "model_used": model_used,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "generation_status": "completed",
    }


def build_extractive_summary(meeting_id, segments, meeting_title=None):
    usable = [seg for seg in segments if (seg.get("text") or "").strip()]
    if not usable:
        raise ValueError("Transcript has no usable text segments.")
    key_points = [seg["text"].strip() for seg in usable[:8]]
    decisions = [
        seg["text"].strip()
        for seg in usable
        if any(word in seg["text"].lower() for word in ("decided", "agreed", "final", "we will", "karna chahiye", "तय हुआ"))
    ][:10]
    action_items = [
        {"item": seg["text"].strip(), "owner": seg.get("participant_name") or "Not specified", "deadline": "Not specified"}
        for seg in usable
        if any(word in seg["text"].lower() for word in ("todo", "action", "follow up", "will do", "need to", "assign", "complete", "karna hai"))
    ][:10]
    questions = [seg["text"].strip() for seg in usable if "?" in seg["text"]][:10]
    counts = {}
    for seg in usable:
        speaker = seg.get("participant_name") or seg.get("speaker_id") or seg.get("speaker") or "UNKNOWN"
        counts[speaker] = counts.get(speaker, 0) + 1
    contributions = [
        {"speaker": speaker, "speaker_id": speaker, "summary": f"{count} finalized segment(s).", "segment_count": count}
        for speaker, count in counts.items()
    ]
    overview = (
        f"Extractive summary generated locally from {len(usable)} finalized transcript "
        f"segment(s) across {len(counts)} speaker label(s). Configure GEMINI_API_KEY for an AI summary."
    )
    return _normalize_summary(
        meeting_id,
        {
            "overview": overview,
            "topics": key_points,
            "detailed_summary": " ".join(key_points),
            "speaker_contributions": contributions,
            "decisions": decisions,
            "action_items": action_items,
            "unresolved_questions": questions,
            "follow_up_points": [],
        },
        meeting_title,
        method="extractive",
    )


def generate_meeting_summary_with_gemini(meeting_id, segments, meeting_title=None):
    if not GENAI_AVAILABLE:
        raise RuntimeError("google-genai SDK is not installed.")
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not configured in backend/.env.")
    model_name = (os.getenv("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    formatted = format_transcript_for_prompt(segments)
    if not formatted:
        raise ValueError("Transcript has no usable text segments.")
    client = genai.Client(api_key=api_key)
    chunks = chunk_transcript_lines(formatted.splitlines(), MAX_CHARS_PER_CHUNK)
    try:
        if len(chunks) == 1:
            result = _call_gemini_json(
                client, model_name,
                f"Meeting Title: {meeting_title or meeting_id}\n\nTranscript:\n{chunks[0]}",
            )
        else:
            parts = [
                _call_gemini_json(
                    client, model_name,
                    f"Meeting Title: {meeting_title or meeting_id}\nChunk {index}/{len(chunks)}:\n{chunk}",
                )
                for index, chunk in enumerate(chunks, start=1)
            ]
            result = _call_gemini_json(
                client, model_name,
                "Consolidate these chronological chunk summaries into one final report "
                "without losing decisions, action items, or unresolved questions:\n\n"
                + json.dumps(parts, ensure_ascii=False),
            )
    except Exception as exc:
        message = str(exc)
        if "API_KEY_INVALID" in message or "401" in message or "403" in message:
            raise RuntimeError("Invalid GEMINI_API_KEY or unauthorized Gemini API access.") from exc
        if "429" in message or "RESOURCE_EXHAUSTED" in message or "quota" in message.lower():
            raise RuntimeError("Gemini API quota exceeded. Please retry later.") from exc
        raise RuntimeError(f"Gemini summary generation failed: {type(exc).__name__}") from exc
    return _normalize_summary(meeting_id, result, meeting_title, method="gemini", model_used=model_name)


def generate_meeting_summary(meeting_id, segments, meeting_title=None):
    if GENAI_AVAILABLE and (os.getenv("GEMINI_API_KEY") or "").strip():
        try:
            return generate_meeting_summary_with_gemini(meeting_id, segments, meeting_title)
        except RuntimeError:
            summary = build_extractive_summary(meeting_id, segments, meeting_title)
            summary["gemini_fallback"] = True
            return summary
    return build_extractive_summary(meeting_id, segments, meeting_title)
