import time

from app import main as main_module
from conftest import silence_pcm, speech_pcm


def test_simulated_ws_tab_and_mic(client, auth_headers, extension_token, monkeypatch):
    texts = iter([
        "Rahul, please share the final report today",
        "Rahul please share the final report today",
        "Priya, I will review it tonight",
    ])

    def fake_transcribe(pcm, start_s):
        return ([{
            "text": next(texts),
            "offset_start": round(start_s + 0.3, 3),
            "offset_end": round(start_s + 1.1, 3),
        }], "en")

    original_create = main_module.session_manager.create_session

    def create_with_fake(**kwargs):
        kwargs["transcribe_fn"] = fake_transcribe
        return original_create(**kwargs)

    monkeypatch.setattr(main_module.session_manager, "create_session", create_with_fake)
    meeting_id = "abc-defg-hij"
    with client.websocket_connect(f"/ws/meetings/{meeting_id}") as frontend:
        assert frontend.receive_json()["type"] == "connection.status"
        started = client.post(
            "/recording/start",
            headers=auth_headers,
            json={
                "meeting_id": meeting_id,
                "event_id": "event-123",
                "conference_id": "xyz",
                "meet_url": "https://meet.google.com/abc-defg-hij",
                "participants": [
                    {"display_name": "Mann Jain", "email": "mann@example.com"},
                    {"display_name": "Rahul Sharma", "email": "rahul@example.com"},
                    {"display_name": "Priya Patel", "email": "priya@example.com"},
                ],
                "local_user_name": "Mann Jain",
                "local_user_email": "mann@example.com",
            },
        )
        assert started.status_code == 200
        session_id = started.json()["session_id"]
        assert "conf-xyz" in started.json()["meeting_aliases"]
        assert "event-123" in started.json()["meeting_aliases"]
        utterance = speech_pcm(1.0) + silence_pcm(1.2)
        with client.websocket_connect(
            f"/ws/extension/audio/{session_id}?token={extension_token}&source=tab"
        ) as tab_ws:
            tab_ws.send_bytes(utterance)
            time.sleep(0.4)
        with client.websocket_connect(
            f"/ws/extension/audio/{session_id}?token={extension_token}&source=mic"
        ) as mic_ws:
            mic_ws.send_bytes(utterance)
            time.sleep(0.4)
            mic_ws.send_bytes(speech_pcm(1.0) + silence_pcm(1.2))
            time.sleep(0.4)
        stopped = client.post(
            "/recording/stop", headers=auth_headers, json={"session_id": session_id}
        )
        assert stopped.status_code == 200
        assert stopped.json()["status"] == "stopped"
        finals = []
        for _ in range(40):
            message = frontend.receive_json()
            if message.get("type") == "transcript.final":
                finals.append(message["segment"])
            if message.get("type") == "recording.stopped":
                break
    assert len(finals) == 2
    assert finals[0]["source"] == "tab"
    assert finals[0]["speaker_id"] == "UNKNOWN"
    assert finals[0]["addressee"] == "Rahul Sharma"
    assert finals[1]["source"] == "mic"
    assert finals[1]["speaker_id"] == "LOCAL_USER"
    assert finals[1]["participant_name"] == "Mann Jain"
    assert finals[1]["addressee"] == "Priya Patel"
    for alias in (meeting_id, "event-123", "conf-xyz"):
        transcript = client.get(f"/meetings/{alias}/transcript", headers=auth_headers)
        assert transcript.status_code == 200
        assert transcript.json()["total"] == 2
    speakers = client.get(f"/meetings/{meeting_id}/speakers", headers=auth_headers).json()
    speaker_ids = {speaker["speaker_id"] for speaker in speakers["speakers"]}
    assert {"UNKNOWN", "LOCAL_USER"} <= speaker_ids
    summary = client.post(f"/meetings/{meeting_id}/summary/generate", headers=auth_headers)
    assert summary.status_code == 200
    assert summary.json()["method"] == "extractive"
