import asyncio

from app import main as main_module
from app.database import get_collection
from conftest import USER_ID


def segment(index, meeting_id="abc-defg-hij", aliases=None, speaker_id="Speaker 1"):
    return {
        "segment_id": f"seg-{index}",
        "id": f"seg-{index}",
        "meeting_id": meeting_id,
        "meeting_aliases": aliases or [meeting_id],
        "user_id": USER_ID,
        "source": "tab",
        "speaker_id": speaker_id,
        "speaker": speaker_id,
        "participant_id": None,
        "participant_name": None,
        "identity_status": "UNKNOWN",
        "identity_confidence": 0.0,
        "addressee": "UNKNOWN",
        "text": f"segment number {index}",
        "language": "en",
        "timestamp": "00:00:01",
        "start_time": "2026-12-31T00:00:01+00:00",
        "offset_start": float(index),
        "offset_end": float(index) + 0.5,
        "created_at": "2026-12-31T00:00:01+00:00",
        "is_final": True,
    }


def seed(segments):
    async def run():
        for seg in segments:
            await get_collection("transcript_segments").insert_one(seg)
    asyncio.run(run())


def test_transcript_full_sorted_retrieval(client, auth_headers):
    seed([segment(i) for i in range(2005, 0, -1)])
    response = client.get("/meetings/abc-defg-hij/transcript?scope=full", headers=auth_headers)
    assert response.status_code == 200
    payload = response.json()
    assert payload["total"] == 2005
    assert payload["total_segments"] == 2005
    assert len(payload["segments"]) == 2005
    offsets = [seg["offset_start"] for seg in payload["segments"]]
    assert offsets == sorted(offsets)
    page = client.get("/meetings/abc-defg-hij/transcript?limit=10&offset=2000", headers=auth_headers)
    assert page.json()["total"] == 2005
    assert len(page.json()["segments"]) == 5


def test_transcript_meeting_aliases(client, auth_headers):
    seed([segment(1, aliases=["abc-defg-hij", "event-123", "conf-xyz", "xyz"])])
    for meeting_id in ("abc-defg-hij", "event-123", "conf-xyz", "xyz"):
        response = client.get(f"/meetings/{meeting_id}/transcript", headers=auth_headers)
        assert response.status_code == 200
        assert response.json()["total"] == 1


def test_transcript_db_error_is_500_not_empty(client, auth_headers, monkeypatch):
    class BrokenCollection:
        def find(self, *args, **kwargs):
            raise RuntimeError("disk exploded")

    monkeypatch.setattr(main_module, "get_collection", lambda name: BrokenCollection())
    response = client.get("/meetings/abc-defg-hij/transcript", headers=auth_headers)
    assert response.status_code == 500
    assert "Database error" in response.json()["detail"]
    speakers = client.get("/meetings/abc-defg-hij/speakers", headers=auth_headers)
    assert speakers.status_code == 500
    mappings = client.get("/meetings/abc-defg-hij/speakers/mappings", headers=auth_headers)
    assert mappings.status_code == 500


def test_speaker_mapping_round_trip(client, auth_headers):
    seed([segment(1), segment(2)])
    response = client.post(
        "/meetings/abc-defg-hij/speakers/map",
        headers=auth_headers,
        json={"speaker_id": "Speaker 1", "participant_id": "rahul@example.com", "participant_name": "Rahul Sharma", "action": "confirm"},
    )
    assert response.status_code == 200
    assert response.json()["identity_status"] == "CONFIRMED"
    mappings = client.get("/meetings/abc-defg-hij/speakers/mappings", headers=auth_headers).json()
    assert mappings["total"] == 1
    assert mappings["mappings"][0]["participant_name"] == "Rahul Sharma"
    transcript = client.get("/meetings/abc-defg-hij/transcript", headers=auth_headers).json()
    assert all(seg["participant_name"] == "Rahul Sharma" for seg in transcript["segments"])
    speakers = client.get("/meetings/abc-defg-hij/speakers", headers=auth_headers).json()
    assert speakers["total"] == 1
    assert speakers["speakers"][0]["segment_count"] == 2
    assert speakers["speakers"][0]["participant_name"] == "Rahul Sharma"
    unmap = client.post(
        "/meetings/abc-defg-hij/speakers/map",
        headers=auth_headers,
        json={"speaker_id": "Speaker 1", "action": "unmap"},
    )
    assert unmap.status_code == 200
    assert client.get("/meetings/abc-defg-hij/speakers/mappings", headers=auth_headers).json()["total"] == 0
    transcript = client.get("/meetings/abc-defg-hij/transcript", headers=auth_headers).json()
    assert all(seg["participant_name"] is None for seg in transcript["segments"])


def test_summary_local_fallback_persisted(client, auth_headers):
    seed([
        {**segment(1), "text": "We decided to ship the backend fix today"},
        {**segment(2), "text": "Rahul will complete the follow up task"},
        {**segment(3), "text": "What about the Hindi transcript quality?"},
    ])
    response = client.post("/meetings/abc-defg-hij/summary/generate", headers=auth_headers)
    assert response.status_code == 200
    payload = response.json()
    assert payload["method"] == "extractive"
    assert payload["generation_status"] == "completed"
    assert payload["decisions"]
    assert payload["action_items"]
    fetched = client.get("/meetings/abc-defg-hij/summary", headers=auth_headers)
    assert fetched.status_code == 200
    assert fetched.json()["overview"] == payload["overview"]


def test_health_and_transcripts_list(client, auth_headers):
    seed([segment(1)])
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["database"]["backend"] == "sqlite"
    assert health.json()["whisper"]["model_size"] == "small"
    listing = client.get("/transcripts", headers=auth_headers)
    assert listing.status_code == 200
    assert listing.json()["total"] == 1
    assert listing.json()["transcripts"][0]["segment_count"] == 1
