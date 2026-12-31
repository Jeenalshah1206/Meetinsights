import re
from typing import Dict, List, Optional

GROUP_PATTERNS = [
    r"\beveryone\b",
    r"\beverybody\b",
    r"\ball of you\b",
    r"\bteam\b",
    r"\bguys\b",
    r"\bfolks\b",
    r"\bdoes anyone\b",
    r"\banyone know\b",
    r"\bsab log\b",
    r"\bsabko\b",
    r"\baap sab\b",
    r"\bkisi ko\b",
    r"\bkoi bata",
    r"सभी लोग",
    r"आप सब",
]

FOLLOWUP_PATTERNS = [
    r"\bwhat do you think\b",
    r"\bcan you explain\b",
    r"\bcould you explain\b",
    r"\bi agree with you\b",
    r"\bas you mentioned\b",
    r"\bwhat about you\b",
    r"\byou mentioned\b",
    r"\byour point\b",
    r"\btumhe kya lagta\b",
    r"\baap batao\b",
    r"\baapka kya\b",
    r"\btum batao\b",
    r"\bhaan.*agree\b",
]

SECOND_PERSON_PATTERNS = [
    r"\byou\b",
    r"\byour\b",
    r"\btum\b",
    r"\btumhe\b",
    r"\btumhara\b",
    r"\baap\b",
    r"\baapko\b",
    r"\baapka\b",
    r"तुम",
    r"आप",
]


def _build_roster(participants):
    roster = []
    seen = set()
    for person in participants or []:
        if isinstance(person, str):
            person = {"display_name": person}
        full_name = (
            person.get("display_name")
            or person.get("participant_name")
            or person.get("name")
            or ""
        ).strip()
        if not full_name:
            continue
        key = full_name.lower()
        if key in seen:
            continue
        seen.add(key)
        roster.append({
            "full_name": full_name,
            "first_name": full_name.split()[0],
            "participant_id": person.get("participant_id") or person.get("email") or full_name,
            "email": (person.get("email") or "").lower(),
        })
    return roster


def _find_names_in_text(text, roster):
    matches = []
    for person in roster:
        found = None
        for name in (person["full_name"], person["first_name"]):
            found = re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.IGNORECASE)
            if found:
                break
        if found:
            matches.append({"person": person, "start": found.start(), "end": found.end()})
    matches.sort(key=lambda item: item["start"])
    return matches


def _result(addressee, status, confidence, mentioned):
    return {
        "addressee": addressee,
        "addressee_status": status,
        "addressee_confidence": confidence,
        "recipient": addressee,
        "recipient_status": status,
        "recipient_confidence": confidence,
        "mentioned_persons": mentioned,
        "attribution_status": status if status != "UNKNOWN" else (
            "CONFIRMED" if mentioned else "UNKNOWN"
        ),
    }


def extract_attribution(
    text,
    speaker_id="UNKNOWN",
    confirmed_speaker_name=None,
    participants=None,
    recent_segments=None,
    language="auto",
):
    clean_text = (text or "").strip()
    if not clean_text:
        return _result("UNKNOWN", "UNKNOWN", 0.0, [])
    roster = _build_roster(participants or [])
    speaker_name = (confirmed_speaker_name or "").strip().lower()
    others = [
        person for person in roster
        if person["full_name"].lower() != speaker_name
        and person["first_name"].lower() != speaker_name
    ]
    name_matches = _find_names_in_text(clean_text, others)
    addressed = set()
    for match in name_matches:
        person = match["person"]
        first = re.escape(person["first_name"])
        full = re.escape(person["full_name"])
        name = rf"(?:{full}|{first})"
        patterns = [
            rf"^(?:(?:hey|hi|hello|arey|sun|suno|ok|okay)\s+)?{name}\s*[,:]",
            rf"^(?:(?:hey|hi|hello|arey|sun|suno)\s+){name}\b",
            rf",\s*{name}\s*[?.!]*$",
            rf"\b{name}\s+(?:can|could|will|would|please|tum|aap|kya|batao|bata|explain|check|share|send|review|complete|kar|karo)\b",
            rf"\b(?:can|could|will|would)\s+you\s*,?\s*{name}\b",
            rf"\b(?:can|could|will|would)\s+you\b[^.?!]*,\s*{name}\s*[?.!]*$",
            rf"^[^,:.?!]*\b{name}\b[^,:.?!]*[,:]",
        ]
        if any(re.search(pattern, clean_text, re.IGNORECASE) for pattern in patterns[:5]):
            addressed.add(person["full_name"].lower())
        elif re.search(patterns[5], clean_text, re.IGNORECASE) and re.search(
            r"^[^,:.?!]*\b(?:and|aur)\b[^,:.?!]*[,:]", clean_text, re.IGNORECASE
        ):
            addressed.add(person["full_name"].lower())
    mentioned = []
    for match in name_matches:
        full_name = match["person"]["full_name"]
        if full_name.lower() not in addressed and full_name not in mentioned:
            mentioned.append(full_name)
    if addressed:
        ordered = [
            match["person"]["full_name"]
            for match in name_matches
            if match["person"]["full_name"].lower() in addressed
        ]
        ordered = list(dict.fromkeys(ordered))
        return _result(
            ordered[0] if len(ordered) == 1 else ordered, "CONFIRMED", 0.9, mentioned
        )
    if any(re.search(pattern, clean_text, re.IGNORECASE) for pattern in GROUP_PATTERNS):
        return _result("ENTIRE_GROUP", "CONFIRMED", 0.85, mentioned)
    if any(re.search(pattern, clean_text, re.IGNORECASE) for pattern in FOLLOWUP_PATTERNS):
        prev_names = []
        for seg in reversed(recent_segments or []):
            prev_speaker = seg.get("speaker_id") or seg.get("speaker")
            prev_name = seg.get("participant_name") or prev_speaker
            if prev_speaker and prev_speaker != speaker_id and prev_speaker != "UNKNOWN":
                if prev_name and prev_name not in prev_names:
                    prev_names.append(prev_name)
                if len(prev_names) > 1:
                    break
        if len(prev_names) == 1:
            return _result(prev_names[0], "CANDIDATE", 0.6, mentioned)
        if len(others) == 1:
            return _result(others[0]["full_name"], "CANDIDATE", 0.55, mentioned)
    if len(others) == 1 and any(
        re.search(pattern, clean_text, re.IGNORECASE) for pattern in SECOND_PERSON_PATTERNS
    ):
        return _result(others[0]["full_name"], "CANDIDATE", 0.55, mentioned)
    return _result("UNKNOWN", "UNKNOWN", 0.0, mentioned)
