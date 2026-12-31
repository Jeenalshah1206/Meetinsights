from datetime import datetime
from typing import Dict, List, Optional


def _parse_ts(value):
    if not value:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def resolve_speaker_identity(
    speaker_id,
    audio_source,
    segment_start=None,
    segment_end=None,
    participants=None,
    authenticated_user=None,
    manual_mappings=None,
):
    manual_mappings = manual_mappings or {}
    if speaker_id in manual_mappings:
        mapping = manual_mappings[speaker_id]
        return {
            "participant_id": mapping.get("participant_id"),
            "participant_name": mapping.get("participant_name"),
            "identity_status": "CONFIRMED",
            "identity_confidence": 1.0,
            "mapping_evidence": "manual_confirmation",
        }
    if audio_source == "mic" or speaker_id == "LOCAL_USER":
        user = authenticated_user or {}
        return {
            "participant_id": user.get("account_id") or user.get("email") or "LOCAL_USER",
            "participant_name": user.get("name") or user.get("email") or "You (local user)",
            "identity_status": "CONFIRMED",
            "identity_confidence": 1.0,
            "mapping_evidence": "local_mic_authenticated_user",
        }
    if not speaker_id or speaker_id == "UNKNOWN":
        return {
            "participant_id": None,
            "participant_name": None,
            "identity_status": "UNKNOWN",
            "identity_confidence": 0.0,
            "mapping_evidence": "insufficient_diarization_overlap",
        }
    seg_start = _parse_ts(segment_start)
    seg_end = _parse_ts(segment_end) or seg_start
    local_email = ((authenticated_user or {}).get("email") or "").lower()
    local_name = ((authenticated_user or {}).get("name") or "").lower()
    remote = []
    present_remote = []
    for person in participants or []:
        if isinstance(person, str):
            person = {"display_name": person}
        email = (person.get("email") or "").lower()
        name = (
            person.get("display_name") or person.get("participant_name") or person.get("name") or ""
        ).lower()
        if (local_email and email == local_email) or (local_name and name == local_name):
            continue
        remote.append(person)
        join = _parse_ts(person.get("first_join_time") or person.get("joinTime"))
        leave = _parse_ts(person.get("last_leave_time") or person.get("leaveTime"))
        if seg_start is not None and join is not None:
            if join <= (seg_end or seg_start) and (leave is None or leave >= seg_start):
                present_remote.append(person)
    candidates = present_remote if present_remote else remote
    if len(candidates) == 1 and (present_remote or len(remote) == 1):
        only = candidates[0]
        return {
            "participant_id": only.get("participant_id") or only.get("email") or only.get("display_name") or only.get("name"),
            "participant_name": only.get("display_name") or only.get("participant_name") or only.get("name") or only.get("email"),
            "identity_status": "CANDIDATE",
            "identity_confidence": 0.65 if present_remote else 0.55,
            "mapping_evidence": "single_remote_participant_present" if present_remote else "single_remote_participant_in_roster",
        }
    return {
        "participant_id": None,
        "participant_name": None,
        "identity_status": "UNKNOWN",
        "identity_confidence": 0.0,
        "mapping_evidence": "ambiguous_multiple_participants" if len(candidates) > 1 else "no_attendance_overlap",
    }
