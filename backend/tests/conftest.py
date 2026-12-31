import math
import os
import struct
import sys

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

for name in ("MONGO_URI", "GEMINI_API_KEY", "HF_TOKEN", "WHISPER_MODEL_SIZE", "WHISPER_MODEL"):
    os.environ.pop(name, None)

from app import database, session_manager as session_manager_module
from app.auth_tokens import issue_extension_token
from app.main import app

USER_ID = "mann@example.com"


def speech_pcm(seconds, amplitude=0.3, frequency=440):
    frames = int(16000 * seconds)
    samples = [
        int(32767 * amplitude * math.sin(2 * math.pi * frequency * i / 16000))
        for i in range(frames)
    ]
    return struct.pack(f"<{len(samples)}h", *samples)


def silence_pcm(seconds):
    return b"\x00\x00" * int(16000 * seconds)


@pytest.fixture(autouse=True)
def isolated_backend(tmp_path, monkeypatch):
    database.configure(mongo_uri=None, sqlite_path=str(tmp_path / "test.db"))
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    monkeypatch.setattr(session_manager_module, "RECORDINGS_DIR", str(recordings))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("HF_TOKEN", raising=False)
    monkeypatch.delenv("MONGO_URI", raising=False)
    yield


@pytest.fixture()
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def auth_headers():
    token = issue_extension_token(USER_ID, USER_ID)["token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def extension_token():
    return issue_extension_token(USER_ID, USER_ID)["token"]
