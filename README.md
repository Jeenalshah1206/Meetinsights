# MeetInsight AI — Fixed

Your original project with the transcription, microphone, diarization, speaker identification, recipient and saved-transcript issues fixed. Full audit: `docs/AUDIT_AND_FIXES.md`.

## Run it (Windows / Antigravity)

1. Unzip and open the `MeetInsight_AI_Fixed` folder in Antigravity.
2. No `.env` step needed. The run script auto-creates `backend/.env` from the example and the app runs fully in local mode: SQLite database, local summary, no Google Calendar/Gemini. Only fill `.env` later if you want those optional upgrades.
3. In the terminal run:

```powershell
powershell -ExecutionPolicy Bypass -File .\run.ps1
```

This uses the included `backend/venv` and `frontend/node_modules` if present, otherwise creates/installs them. Backend: http://127.0.0.1:8000 — Website: http://127.0.0.1:5173

4. Load the extension: `chrome://extensions` → Developer mode ON → Load unpacked → select `chrome_extension` → pin it. If you loaded the old version before, click its reload icon instead.
5. Join Google Meet, inform everyone, click the extension on the Meet tab, tick consent, keep **Microphone ON**, Start. First start may open a mic-permission tab — Allow it, then Start again.
6. Stop from popup/side panel. Open the meeting on the website → Transcript tab: full saved transcript with speaker → recipient, timestamps and language.

First transcription downloads Whisper `small` (about 500 MB). Live text lags speech by a few seconds on CPU; timestamps stay correct. For a faster/lighter model set `WHISPER_MODEL_SIZE=base` in `backend/.env` (less accurate Hindi/Hinglish).

## What was fixed

- **Random transcript:** extension audio was captured at the browser's real sample rate but sent as 16 kHz. Now truly resampled to 16 kHz mono. Backend no longer amplifies noise, no fixed 4-second word-cutting windows — VAD utterance segmentation, `small` model, beam 5, hallucination filtering, auto language, never translate.
- **Slow:** model loaded once, one fair queue for tab+mic (mic no longer starved), diarization moved to a final pass instead of competing live on CPU, `.env` now actually loaded before settings are read.
- **Mic not recorded:** mic is ON by default, permission flow fixed, mic failure stops loudly with an error instead of silently recording tab-only. Your voice is labelled as the local user.
- **Diarization / speaker ID / who-to-whom:** final diarization pass (pyannote if installed + `HF_TOKEN`, otherwise honest Unknown — never fake speakers), speaker registry, manual mapping on the website, recipient detection on every segment, shown as Speaker → Recipient.
- **Transcript saved and seen:** SQLite fallback when MongoDB is not configured, stable user identity across logins, full transcript endpoint sorted with no cap, Meeting Details/Transcripts/Live pages actually fetch and render all saved segments, TXT/JSON export.

## Optional: real diarization

Pyannote is heavy and not in the default requirements. To enable speaker turns on the tab recording:

```powershell
backend\venv\Scripts\python.exe -m pip install pyannote.audio
```

Accept the `pyannote/speaker-diarization-community-1` conditions on Hugging Face and put a read token as `HF_TOKEN` in `backend/.env`. Without it, remote speakers stay Unknown/provisional and you map them manually — the app never invents names.

## Tests

```powershell
backend\venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt
backend\venv\Scripts\python.exe -m pytest backend\tests -q
```

## Security

Never share a zip containing `backend/.env`, and never paste secret values into chat. Rotate any credentials you shared before and keep new values only in `backend/.env`.
