import asyncio

from app.diarizer import PyannoteLiveDiarizer, match_turns
from app.nlp_attribution import extract_attribution
from app.session_manager import RecordingSession, texts_are_echo
from app.speaker_identity import resolve_speaker_identity
from conftest import USER_ID, speech_pcm

PARTICIPANTS = [
    {"display_name": "Mann Jain", "email": USER_ID},
    {"display_name": "Rahul Sharma", "email": "rahul@example.com"},
    {"display_name": "Priya Patel", "email": "priya@example.com"},
]


def test_recipient_vocative_and_mentions():
    result = extract_attribution(
        "Rahul, can you share the report Priya mentioned?",
        speaker_id="LOCAL_USER",
        confirmed_speaker_name="Mann Jain",
        participants=PARTICIPANTS,
    )
    assert result["addressee"] == "Rahul Sharma"
    assert result["recipient"] == "Rahul Sharma"
    assert result["addressee_status"] == "CONFIRMED"
    assert result["mentioned_persons"] == ["Priya Patel"]


def test_recipient_group_and_unknown():
    group = extract_attribution("Everyone, please review this today", participants=PARTICIPANTS)
    assert group["addressee"] == "ENTIRE_GROUP"
    unknown = extract_attribution("The build passed yesterday", participants=PARTICIPANTS)
    assert unknown["addressee"] == "UNKNOWN"
    assert unknown["recipient_status"] == "UNKNOWN"


def test_recipient_followup_and_single_other():
    followup = extract_attribution(
        "What do you think about this approach?",
        speaker_id="LOCAL_USER",
        participants=PARTICIPANTS,
        recent_segments=[{"speaker_id": "Speaker 1", "participant_name": "Rahul Sharma"}],
    )
    assert followup["addressee"] == "Rahul Sharma"
    assert followup["addressee_status"] == "CANDIDATE"
    single = extract_attribution(
        "Tum kal aa sakte ho?",
        speaker_id="LOCAL_USER",
        confirmed_speaker_name="Mann Jain",
        participants=PARTICIPANTS[:2],
    )
    assert single["addressee"] == "Rahul Sharma"
    assert single["addressee_status"] == "CANDIDATE"


def test_speaker_identity_mic_unknown_and_candidate():
    mic = resolve_speaker_identity(
        "LOCAL_USER", "mic",
        participants=PARTICIPANTS,
        authenticated_user={"account_id": USER_ID, "email": USER_ID, "name": "Mann Jain"},
    )
    assert mic["participant_name"] == "Mann Jain"
    assert mic["identity_status"] == "CONFIRMED"
    unknown = resolve_speaker_identity("UNKNOWN", "tab", participants=PARTICIPANTS)
    assert unknown["identity_status"] == "UNKNOWN"
    assert unknown["participant_name"] is None
    candidate = resolve_speaker_identity(
        "Speaker 1", "tab",
        participants=PARTICIPANTS[:2],
        authenticated_user={"email": USER_ID, "name": "Mann Jain"},
    )
    assert candidate["participant_name"] == "Rahul Sharma"
    assert candidate["identity_status"] == "CANDIDATE"


def test_diarizer_never_fakes_speaker():
    assert match_turns([], 0.0, 2.0) == ("UNKNOWN", 0.0)
    turns = [{"speaker_id": "Speaker 2", "start_time": 1.0, "end_time": 3.0}]
    speaker, confidence = match_turns(turns, 1.2, 2.8)
    assert speaker == "Speaker 2"
    assert confidence > 0.9


class FakeTurn:
    def __init__(self, start, end):
        self.start = start
        self.end = end


class FakeAnnotation:
    def itertracks(self, yield_label=True):
        yield FakeTurn(0.0, 1.5), None, "SPEAKER_00"
        yield FakeTurn(1.5, 3.0), None, "SPEAKER_01"


def test_diarizer_final_pass_wired(tmp_path):
    pcm_path = tmp_path / "tab.pcm"
    pcm_path.write_bytes(speech_pcm(3.0))
    received = []

    async def on_diarization(turns):
        received.extend(turns)

    async def on_status(status):
        return None

    async def on_error(message):
        raise AssertionError(message)

    diarizer = PyannoteLiveDiarizer(
        on_diarization, on_status, on_error, pipeline=lambda audio: FakeAnnotation()
    )
    turns = asyncio.run(diarizer.run_final_pass(str(pcm_path)))
    assert [turn["speaker_id"] for turn in turns] == ["Speaker 1", "Speaker 2"]
    assert received == turns
    assert diarizer.match_speaker(0.2, 1.2)[0] == "Speaker 1"


def test_merge_participants_dedup_and_preserves_intervals():
    from app.session_manager import merge_participants

    existing = [
        {
            "participant_id": "conferenceRecords/c1/participants/p1",
            "display_name": "Rahul Sharma",
            "first_join_time": "2027-01-01T10:01:00+00:00",
            "last_leave_time": None,
        }
    ]
    incoming = [
        {
            "participant_id": "conferenceRecords/c1/participants/p1",
            "display_name": "Rahul Sharma",
            "first_join_time": "2027-01-01T10:00:00+00:00",
            "last_leave_time": "2027-01-01T10:15:00+00:00",
        },
        {
            "participant_id": "conferenceRecords/c1/participants/p2",
            "display_name": "Priya Patel",
            "first_join_time": "2027-01-01T10:02:00+00:00",
            "last_leave_time": "2027-01-01T10:14:00+00:00",
        },
    ]
    merged = merge_participants(existing, incoming)
    assert len(merged) == 2
    p1 = merged[0]
    assert p1["participant_id"] == "conferenceRecords/c1/participants/p1"
    assert p1["first_join_time"] == "2027-01-01T10:00:00+00:00"
    assert p1["last_leave_time"] == "2027-01-01T10:15:00+00:00"
    assert merged[1]["display_name"] == "Priya Patel"


def test_merge_participants_empty_response_keeps_existing():
    from app.session_manager import merge_participants

    existing = [
        {
            "participant_id": "conferenceRecords/c1/participants/p1",
            "display_name": "Rahul Sharma",
            "first_join_time": "2027-01-01T10:00:00+00:00",
            "last_leave_time": "2027-01-01T10:10:00+00:00",
        }
    ]
    merged = merge_participants(existing, [])
    assert len(merged) == 1
    assert merged[0]["display_name"] == "Rahul Sharma"
    assert merged[0]["last_leave_time"] == "2027-01-01T10:10:00+00:00"


def test_merge_participants_does_not_merge_same_display_name():
    from app.session_manager import merge_participants

    existing = [{"display_name": "Alex", "first_join_time": "2027-01-01T10:00:00+00:00"}]
    incoming = [{"display_name": "Alex", "first_join_time": "2027-01-01T10:05:00+00:00"}]
    merged = merge_participants(existing, incoming)
    assert len(merged) == 2


def test_mic_attribution_and_echo_dedup():
    async def scenario():
        session = RecordingSession(
            "session-echo", "recording-echo", USER_ID, "abc-defg-hij",
            participants=PARTICIPANTS,
            local_user={"account_id": USER_ID, "email": USER_ID, "name": "Mann Jain"},
        )
        tab = await session._handle_transcript(
            "Rahul, please share the final report today", True, "en",
            source="tab", offset_start=1.0, offset_end=3.0,
        )
        echo = await session._handle_transcript(
            "Rahul please share the final report today", True, "en",
            source="mic", offset_start=1.4, offset_end=3.4,
        )
        mic = await session._handle_transcript(
            "Priya, I will review it tonight", True, "en",
            source="mic", offset_start=5.0, offset_end=6.5,
        )
        return session, tab, echo, mic

    session, tab, echo, mic = asyncio.run(scenario())
    assert tab["speaker_id"] == "UNKNOWN"
    assert tab["addressee"] == "Rahul Sharma"
    assert echo is None
    assert session.echo_dropped == 1
    assert mic["speaker_id"] == "LOCAL_USER"
    assert mic["participant_name"] == "Mann Jain"
    assert mic["identity_status"] == "CONFIRMED"
    assert mic["addressee"] == "Priya Patel"
    assert mic["recipient"] == "Priya Patel"
    assert texts_are_echo("please share the report", "please share the report today")
