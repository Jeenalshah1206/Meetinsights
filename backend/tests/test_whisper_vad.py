import asyncio
import os

from app.whisper_live import (
    LiveWhisperTranscriber,
    UtteranceSegmenter,
    filter_segments,
    is_hallucination,
    whisper_config,
)
from conftest import silence_pcm, speech_pcm


def chunked(data, size):
    return [data[i:i + size] for i in range(0, len(data), size)]


def test_vad_utterance_bounds_and_reassembly():
    segmenter = UtteranceSegmenter()
    audio = silence_pcm(0.5) + speech_pcm(1.0) + silence_pcm(1.2)
    utterances = []
    for chunk in chunked(audio, 3201):
        utterances.extend(segmenter.feed(chunk))
    utterances.extend(segmenter.flush())
    assert len(utterances) == 1
    assert 0.1 <= utterances[0]["start_s"] <= 0.35
    assert 1.35 <= utterances[0]["end_s"] <= 1.65


def test_vad_per_source_independence():
    tab = UtteranceSegmenter()
    mic = UtteranceSegmenter()
    tab_audio = silence_pcm(0.3) + speech_pcm(0.8) + silence_pcm(1.0)
    mic_audio = silence_pcm(1.5) + speech_pcm(0.8) + silence_pcm(1.0)
    tab_out = []
    mic_out = []
    tab_chunks = chunked(tab_audio, 1600)
    mic_chunks = chunked(mic_audio, 1600)
    for index in range(max(len(tab_chunks), len(mic_chunks))):
        if index < len(tab_chunks):
            tab_out.extend(tab.feed(tab_chunks[index]))
        if index < len(mic_chunks):
            mic_out.extend(mic.feed(mic_chunks[index]))
    assert len(tab_out) == 1
    assert len(mic_out) == 1
    assert mic_out[0]["start_s"] > tab_out[0]["start_s"] + 0.8


def test_vad_min_and_max_bounds():
    short = UtteranceSegmenter()
    out = short.feed(speech_pcm(0.1) + silence_pcm(1.0))
    out.extend(short.flush())
    assert out == []
    capped = UtteranceSegmenter(max_utterance_ms=2000)
    out = capped.feed(speech_pcm(5.0) + silence_pcm(1.0))
    out.extend(capped.flush())
    assert len(out) >= 2
    for utterance in out:
        assert utterance["end_s"] - utterance["start_s"] <= 2.1


def test_vad_silence_gap_preserves_timeline():
    segmenter = UtteranceSegmenter()
    segmenter.feed(silence_pcm(0.3))
    segmenter.feed_silence(32000)
    out = segmenter.feed(speech_pcm(0.8) + silence_pcm(1.0))
    assert len(out) == 1
    assert out[0]["start_s"] >= 0.95


def test_timestamp_offset_applied_once():
    received = []

    async def on_segments(segments, language):
        received.extend(segments)

    async def on_status(status):
        return None

    async def on_error(message):
        raise AssertionError(message)

    def fake_transcribe(pcm, start_s):
        return ([{
            "text": "hello team",
            "offset_start": round(start_s + 0.1, 3),
            "offset_end": round(start_s + 0.9, 3),
        }], "en")

    async def scenario():
        transcriber = LiveWhisperTranscriber(
            on_segments, on_status, on_error, source="tab", transcribe_fn=fake_transcribe
        )
        task = asyncio.create_task(transcriber.run())
        await asyncio.sleep(0.05)
        transcriber.enqueue_audio(silence_pcm(2.0) + speech_pcm(1.0) + silence_pcm(1.2))
        await asyncio.sleep(0.2)
        await transcriber.stop()
        await asyncio.wait_for(task, timeout=5)

    asyncio.run(scenario())
    assert len(received) == 1
    assert 1.7 <= received[0]["offset_start"] <= 2.0


def test_hallucination_filter():
    assert is_hallucination({"text": "thank you", "no_speech_prob": 0.9, "avg_logprob": -1.4})
    assert is_hallucination({"text": "hello hello hello hello hello hello", "no_speech_prob": 0.1, "avg_logprob": -0.2})
    assert is_hallucination({"text": "random words here", "compression_ratio": 3.1})
    assert is_hallucination({"text": "mumbling", "no_speech_prob": 0.7, "avg_logprob": -1.2})
    assert not is_hallucination({"text": "thank you", "no_speech_prob": 0.05, "avg_logprob": -0.2})
    assert not is_hallucination({"text": "Rahul, kal ka plan ready hai", "no_speech_prob": 0.05, "avg_logprob": -0.3})
    kept = filter_segments([
        {"text": "real speech", "no_speech_prob": 0.05, "avg_logprob": -0.3},
        {"text": "thanks for watching", "no_speech_prob": 0.95, "avg_logprob": -1.5},
    ])
    assert [seg["text"] for seg in kept] == ["real speech"]


def test_whisper_config_defaults_and_base_compat(monkeypatch):
    monkeypatch.delenv("WHISPER_MODEL_SIZE", raising=False)
    monkeypatch.delenv("WHISPER_MODEL", raising=False)
    cfg = whisper_config()
    assert cfg["model_size"] == "small"
    assert cfg["compute_type"] == "int8"
    assert cfg["beam_size"] == 5
    assert cfg["language"] is None
    assert cfg["task"] == "transcribe"
    monkeypatch.setenv("WHISPER_MODEL_SIZE", "base")
    assert whisper_config()["model_size"] == "base"
    assert os.getenv("WHISPER_MODEL_SIZE") == "base"
