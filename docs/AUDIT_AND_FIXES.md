# MeetInsight AI — Audit and Fixes

Audit of Mann's original project (234 MB zip) and fixes applied. Real-meeting accuracy still needs verification on his machine.


---

# MeetInsight backend audit (pre-fix evidence)

Scope read as text only: all `backend/app/*.py`, `backend/requirements.txt`, plus
read-only `frontend/src` expectations. Original code was not run. Line references
are to the extracted originals before the fix.

## Frontend contract found (read-only)

- Live page (`frontend/src/pages/LiveMeetingPage.jsx`) connects
  `WS /ws/meetings/{id}` and handles `transcript.partial`, `transcript.final`
  (also legacy `transcript_segment`) with `payload.segment.segment_id`,
  `recording.started/stopped`, `transcription.status`, `diarization.status`,
  `speaker.diarized` with `payload.reconciled[] {segment_id, speaker_id}`, and
  `speaker.mapped {speaker_id, participant_name, identity_status,
  identity_confidence}`. It renders `segment.participant_name || segment.speaker`,
  `segment.identity_status`, and `segment.addressee` (string or array).
- Services expect `GET /meetings/{id}/transcript?scope=full|my_attendance`
  returning `{segments: [...]}`, `GET /transcripts`,
  `GET /meetings/{id}/speakers/mappings`, `POST /meetings/{id}/speakers/map`
  `{speaker_id, participant_id, participant_name, action: confirm|unmap}`,
  `GET /meetings/{id}/summary`, `POST .../summary/generate|regenerate`,
  `GET /recordings`, `GET /recordings/{id}/stream|download`.
- Extension protocol kept unchanged: `WS /ws/extension/audio/{session_id}?token=&source=tab|mic`,
  binary PCM16 16 kHz mono frames.

## 1. Inaccurate / slow / random multilingual live transcript

- `whisper_live.py`: default model `base`, `beam_size=1`, fixed 4.0 s windows
  (`WHISPER_WINDOW_SECONDS`, `CHUNK_WINDOW_BYTES`). Fixed windows cut words and
  sentences at arbitrary points; no overlap and no utterance segmentation, so
  Hindi/Hinglish context is lost every 4 s. `base` + beam 1 is weak for
  Hindi/Hinglish. Language is auto-detected independently per 4 s chunk, so
  short chunks flip randomly between Hindi/English/script.
- `whisper_live.py:_transcribe_sync`: peak gain normalization
  (`if max_amp < 0.08: audio *= 0.5/max_amp`) amplifies room noise, keyboard,
  fan and silence hiss up to half full-scale before Whisper, directly causing
  hallucinated words on near-silence.
- Hallucination filter is only `no_speech_prob > 0.85 or avg_logprob < -1.5`:
  no `compression_ratio` check, no repetition-loop detection, no known
  hallucination phrases, no combined-confidence rule. Internal VAD threshold
  0.35 is permissive. Dedup is exact-match against only the previous segment
  text, which both misses near-duplicates and suppresses a legitimately
  repeated sentence.
- One module-level `ThreadPoolExecutor(max_workers=1)` is shared by the tab
  and mic transcribers, and each transcriber `await`s transcription inline in
  its `run()` loop. While one 4 s window transcribes, both audio queues back
  up; queues are bounded at 60 chunks and `enqueue_audio` silently drops the
  oldest chunk. Dropped bytes are never counted in `_bytes_processed`, so all
  later timestamps drift earlier than real time, and dropped speech is simply
  missing. If chunks are large, `buffer` can also grow far beyond one window
  and is transcribed as one huge block, adding latency.
- `main.py` imports `.session_manager`, `.database`, `.auth_tokens` (which
  transitively read `WHISPER_*`, `MONGO_URI`, `HF_TOKEN`, `SESSION_SECRET` at
  import time) **before** `load_dotenv()` runs, so values in `backend/.env`
  are ignored unless exported in the shell or passed via `--env-file`. The
  user's tuned model/token settings therefore silently never applied.
- `requirements.txt` is a UTF-16 `pip freeze` dump (future-dated pins) and
  does not contain `pyannote.audio`/`torch` at all.
- Per-segment Gemini translation (`session_manager._handle_transcript`) runs
  before broadcast when an output language is set, adding network latency to
  every live segment; summary generation is a blocking sync Gemini call inside
  an async endpoint, stalling the event loop and both WebSockets.

## 2. Mic not transcribed

- Mic shares the single Whisper executor with tab audio (above): continuous
  tab speech starves the mic worker, its 60-chunk queue drops oldest audio,
  and the user's own speech disappears. `_handle_mic_tx_status` is `pass`, so
  mic transcription status/errors are invisible in the UI.
- No echo handling: speaker output picked up by the mic is transcribed again
  as `LOCAL_USER`, duplicating remote speech under the wrong speaker; there is
  no cross-source dedup.
- On stop, `stop()` sets `status="stopped"` first (late chunks dropped), and
  if a transcriber queue is full the `None` sentinel is lost, so the flush of
  buffered audio never runs and the task is cancelled after 8 s — the last
  utterance is lost. Same sentinel-loss bug in the diarizer.
- Mic segments get `speaker_id="LOCAL_USER"` but `participant_id` /
  `participant_name` are never set, so the UI shows the raw label and the
  mapping panel treats the local user as unmapped.

## 3. Diarization / speaker ID / recipient not working

- `pyannote.audio`/`torch` are absent from `requirements.txt`, so
  `PYANNOTE_AVAILABLE` is False and the diarizer always reports
  `unavailable`. Even if installed, `HF_TOKEN` is read at import time before
  `load_dotenv()` (above), so the token in `.env` is missed.
- Live diarization runs pyannote on fixed 15 s windows on CPU concurrently
  with Whisper, competing for the same cores and slowing transcription.
  Speaker labels are only consistent within one window: `Speaker 1` in window
  N may be a different person in window N+1, yet turns are appended as if
  globally consistent. Re-running `_handle_diarization` also re-adds durations
  into `_speaker_stats`, double-counting.
- `diarizer.match_speaker` returns the fabricated label `"Speaker 1"` with
  confidence 0.0 when nothing overlaps, so every remote segment is labelled
  Speaker 1 whether or not diarization ran — a fake identity.
- `speaker_identity.resolve_speaker_identity` is never called anywhere.
  `RecordingSession.participants` is initialized to `[]` and never populated:
  `/recording/start` accepts no participant roster and nothing fetches
  attendance into the session. Therefore identity is always `UNKNOWN` for tab
  audio, and `nlp_attribution.extract_attribution` runs with an empty roster,
  so named addressees/mentions can never be found; only group phrases and a
  narrow follow-up pattern can fire. Recipient attribution is present in the
  segment dict but effectively always `UNKNOWN`.
- Speaker registry rows are only written from diarization turns
  (`_handle_diarization`), so with diarization unavailable `GET
  /meetings/{id}/speakers` is always empty. Mapping endpoints swallow all DB
  errors (`except: pass`) and still broadcast/return success, so a mapping can
  appear saved while nothing persisted. Reconciliation skips any segment with
  `identity_status == "CONFIRMED"` and never re-applies manual mappings after
  the final diarization pass relabels segments.
- The final full-recording diarization pass exists in `stop()` but silently
  returns `[]` when the pipeline is missing, and stale `speakers` rows from
  live windows are never cleaned up.

## 4. Transcript not saved / not visible

- Persistence is Mongo-only (`database.py` defaults to
  `mongodb://localhost:27017`, read before `load_dotenv()`). Every write is
  wrapped in `except Exception: pass`, so with Mongo down (or pointing at the
  wrong URI) segments, speakers, mappings, recordings and summaries are
  silently discarded while the UI still shows live segments that vanish on
  reload.
- `GET /meetings/{id}/transcript` returns `{"segments": []}` on any DB error,
  has no sort (order is storage order, effectively random), and caps at
  `to_list(length=2000)`, truncating long meetings.
- Identity mismatch: `account_id` is a fresh random token per Google login
  (`secrets.token_urlsafe(32)` in the OAuth callback) and is used as
  `user_id` for saved segments and as the extension-token subject. After
  re-login, the transcript endpoint queries with the new `account_id` and
  finds nothing saved under the previous one.
- `main.py` raises `RuntimeError` at import if any Google OAuth env var is
  missing, so the whole backend — including transcript/speaker/summary
  endpoints that need no Google access — fails to start without OAuth config.
  Data endpoints also require a live Google session (`get_credentials`) even
  for purely local data.
- `broadcast_to_meeting` forwards every event to **all** open frontend
  sockets regardless of meeting (cross-meeting leak), yet a page opened or
  refreshed mid-meeting receives no replay of already-saved segments, so the
  live transcript looks empty until the next utterance.
- Summary: `_build_extractive_summary` exists but is never called; generation
  requires Gemini and returns 503 without a key/quota, so no summary is ever
  produced offline. `GET /transcripts` and recording stream/download routes
  expected by the frontend do not exist.
- `gemini_live.py` is dead code (never imported).

## Fix summary (applied in backend/)

- Env is loaded before app imports; backend starts without Google OAuth
  (OAuth routes return 503, local data routes work). Stable `user_id` is the
  Google email; legacy random `account_id` rows are still matched.
- Whisper: model loaded once, default `small` (env `WHISPER_MODEL_SIZE`, kept
  compatible; set `WHISPER_MODEL_SIZE=base` for the lightweight/faster option
  on weaker CPUs, at lower Hindi/Hinglish accuracy), int8, `language=None`,
  `task="transcribe"`, beam 5, `condition_on_previous_text=False`, no gain
  normalization, strong hallucination filters (combined no-speech/logprob,
  compression ratio, repetition loops, known phrases at low confidence).
- Per-source energy-VAD utterance segmentation (pre-roll, hangover, min/max
  utterance) replaces fixed windows; one bounded shared utterance job queue
  feeds the single model worker FIFO across tab+mic so neither starves;
  bounded audio queues preserve the timeline with silence-gap accounting when
  a chunk must be dropped; timestamps are offset exactly once.
- Mic is `LOCAL_USER` with participant identity from the session; cross-source
  echo dedup drops near-duplicate tab/mic segments within a short window.
- Diarization no longer competes live: final pass only, pyannote optional and
  gated on `HF_TOKEN`; otherwise speaker is honestly `UNKNOWN`/provisional,
  never a fabricated `Speaker 1`. Speaker registry is maintained from every
  final segment plus diarization turns; mappings persist, apply to segments,
  survive reconciliation, and are broadcast.
- Recipient attribution runs on every final segment with the session roster
  (participants accepted at `/recording/start`): vocatives, group address,
  follow-up to previous speaker, single-other-participant candidate, mentions
  kept separate; both `addressee*` and `recipient*` fields are emitted.
- Persistence: Mongo when `MONGO_URI` is configured (with SQLite fallback on
  failure), otherwise SQLite (`SQLITE_PATH`, default `backend/meetinsight.db`)
  behind the same `get_collection` async API. Write failures are surfaced, not
  swallowed. Transcript endpoint returns the full saved list sorted by
  `offset_start`; frontend WS replays saved segments on connect and broadcasts
  only to that meeting (plus meet-code alias).
- Summary: Gemini when configured, otherwise a transcript-grounded local
  extractive summary; generation runs off the event loop and is persisted.
- `requirements.txt` rewritten as UTF-8 direct dependencies;
  `requirements-dev.txt` adds pytest/httpx. Pyannote/torch stay optional and
  are not installed by default.

## Meeting ID handling (frontend track follow-up)

- `POST /recording/start` accepts `meeting_id`, `meet_code`, `conference_id`,
  `event_id`, `meet_url`, and `meeting_aliases`/`aliases` in the extension
  payload. Primary id priority: `meeting_id` > `meet_code` > `conference_id` >
  `event_id` > meet code parsed from `meet_url`. All supplied ids, the parsed
  meet code, `conf-{conference_id}`, and the raw id behind a `conf-` prefix are
  stored as `meeting_aliases` on the session, recording, every transcript
  segment, speakers, mappings, and summary.
- Transcript, speakers, mappings, and summary endpoints match either
  `meeting_id` or any entry in `meeting_aliases`, so a calendar `event_id`,
  `conf-{conferenceId}`, raw conference id, or meet code all resolve to the
  same saved data as long as the extension start payload carried at least one
  of them (or the meet URL). Frontend WS broadcasts go to sockets registered
  under the primary id or any alias, and saved segments replay on connect.
- `GET /meetings/{id}/transcript` returns segments sorted by `offset_start`
  then `start_time`, with no default cap (`limit`/`offset` optional) and
  `total`/`total_segments`/`count` fields. Speakers and mappings likewise
  return the full sorted list with `total`. Database failures return HTTP 500
  with a detail message; they never return a silent empty list.

## Dependencies

- No new runtime dependencies. `backend/requirements.txt` was rewritten from
  the UTF-16 freeze dump to the direct packages already present in the
  existing venv (fastapi, uvicorn, python-dotenv, itsdangerous, motor,
  pymongo, google-auth-oauthlib, google-api-python-client, google-genai,
  faster-whisper, numpy, websockets). SQLite persistence uses the standard
  library. Pyannote/torch remain optional and uninstalled; without them (or
  without `HF_TOKEN`) remote speakers stay `UNKNOWN`/provisional.
- Test-only additions in `backend/requirements-dev.txt`: `pytest`, `httpx`.
  Install only if running tests: `pip install -r backend/requirements-dev.txt`.
- Whisper model: default `small` via `WHISPER_MODEL_SIZE`. For the
  lightweight option on a weaker CPU set `WHISPER_MODEL_SIZE=base` (faster,
  lower Hindi/Hinglish accuracy). The model downloads on first use.


---

# MeetInsight AI — Chrome Extension Audit (pre-fix evidence, then fix map)

Scope: `MeetInsight_AI_Fixed/chrome_extension/` only. Backend read read-only for the
WebSocket contract. Line numbers below refer to the code **before** this fix.

## Backend contract (read-only, unchanged)

- `backend/app/main.py:1193` — `WS /ws/extension/audio/{session_id}?token=...&source=tab|mic`.
  Invalid source closes `4002`, bad token `4001`, unknown/foreign session `4003`.
  Every binary frame is passed raw to `session.handle_audio_chunk(data, source=source)`.
- `backend/app/session_manager.py:17` and `whisper_live.py:23` — `SAMPLE_RATE = 16000`;
  frames are treated as mono PCM16LE at 16 kHz. There is **no header, sequence field, or
  sample-rate field on the wire**, so sequence numbers can only be client-side counters
  unless the backend protocol changes. The fix keeps the wire protocol byte-identical:
  raw binary PCM16LE mono 16 kHz, one socket per tagged source (`source=tab`, `source=mic`).

## Root cause 1 — microphone not recorded (several stacked causes)

1. **Mic was opt-in and off by default in the popup.**
   `popup.html:133` mic checkbox unchecked, labelled "optional"; `popup.js:227`
   `includeMic = micConsentCheck.checked && micPermissionGranted`. Background defaulted
   `micEnabled: false` (`background.js:18`, `Boolean(request.includeMic)` at `:262`/`:278`)
   and offscreen defaulted `includeMic = false` (`offscreen.js:120`), only calling
   `startMicCapture` when truthy (`offscreen.js:189-191`). A normal Start therefore
   recorded tab audio only, by design.
2. **Stale in-memory permission flag gated the mic.**
   `popup.js:20` `micPermissionGranted = false`, restored only if both storage flags were
   set (`popup.js:155-164`). If the restore raced the Start click, or `micEnabled` was
   stored false, `includeMic` silently became false even with the box checked. The flag
   also goes stale the other way: revoke mic in Chrome settings and the flag stays true,
   so the popup skips any probe and the offscreen failure is swallowed (see 4). The
   sidepanel (`sidepanel.js:92-97`) blocked Start purely on the same stored flag, so a
   user who granted permission in Chrome settings but never through the permission page
   was still blocked.
3. **Permission flow was broken in the popup and disconnected in the tab.**
   `popup.js:184-197` called `getUserMedia` inside the MV3 popup. Chrome closes the popup
   when the permission prompt takes focus, so the promise/catch often never runs and the
   fallback permission tab never opens. When the permission tab did open
   (`mic_permission.js`), it only wrote storage flags: no message back, no
   `storage.onChanged` listener in popup/sidepanel, so an already-open UI never updated,
   and the user had to guess to retry. Worse, sidepanel Start consumed the
   `tabCapture.getMediaStreamId` **before** the permission check (`sidepanel.js:89-96`),
   then aborted — burning the one-shot stream id. The permission page also required a
   manual button click, never checked current permission state, and conflated
   "permission granted" with the "mic enabled" preference (`mic_permission.js:9,14`).
4. **Offscreen mic failure was swallowed — silent tab-only continue.**
   `offscreen.js:110-117`: any mic error (denied, no device, busy, WS failure) was
   `console.warn(... continuing with tab audio only)`, set `micEnabled:false` +
   `lastError`, and `startCapture` still resolved success. Background (`background.js:282-293`)
   and popup (`popup.js:244`) therefore reported "Recording started successfully!".
   This is the direct "mic not recorded but everything looked fine" path. Note an
   offscreen document cannot show a permission prompt: if permission was not already
   granted for the extension origin, its `getUserMedia` (`offscreen.js:58`) rejects
   immediately with `NotAllowedError` — exactly the error being swallowed.
5. **Shared status state hid mic state.** One `audioDetectedNotified` and one
   `silentFrameCount` were shared by tab and mic (`offscreen.js:25-26`). Whichever source
   produced audio first suppressed the other's "Active" status. The mic handler never
   incremented `silentFrameCount` (`offscreen.js:96` only tested `=== 12`, a value only
   the tab handler produced), so mic "No Audio" depended on tab silence. `lastError` was
   never cleared, so a stale mic error could also stick in the sidepanel forever
   (`sidepanel.js:24`), or be overwritten by later patches — either way untrustworthy.
6. **Already-running short-circuit.** `offscreen.js:121-124`: if the tab socket was open,
   `startCapture` returned success immediately — even for a different session, and even
   if the mic had never started.

## Root cause 2 — random/garbled transcript (sample-rate mislabel)

- `offscreen.js:68` and `:145` created `new AudioContext({ sampleRate: 16000 })` and then
  sent raw `ScriptProcessor` buffers (`:73`, `:154`) as if they were 16 kHz. The code
  **never read `audioContext.sampleRate` and never resampled**. Chrome does not guarantee
  the requested rate: hardware, the tab-capture stream, or the mic device commonly pin
  the context to 44100/48000 Hz. At 48 kHz the backend (fixed 16 kHz) receives 3x too many
  samples and interprets speech at one-third speed/pitch — a classic cause of random,
  unrelated Whisper output. Chunk duration also shrank (4096 samples = 256 ms at 16 kHz,
  85 ms at 48 kHz), disturbing backend VAD/segmentation timing.
- Only channel 0 was sent (`getChannelData(0)`, `offscreen.js:81,157`) with a 1-channel
  ScriptProcessor; no explicit downmix, so stereo tab audio handling depended on
  implicit channel interpretation.
- `ScriptProcessorNode` is deprecated and runs on the main thread; jank drops/duplicates
  blocks with no counters to reveal it. No sequence numbers, chunk/byte counters, or
  `bufferedAmount` backpressure existed, so dropped audio was invisible.

## Root cause 3 — tab audio, reconnect, and status errors

- **Double path to speakers:** tab source connected directly to `destination`
  (`offscreen.js:152`) **and** through the ScriptProcessor to `destination` (`:185`).
  The processor never wrote its output buffer, so the second path was silence in
  practice, but the graph was one edit away from doubled/echoed playback and wasted a
  render path. Mic correctly used a zero-gain node (`:76-107`); tab did not.
- **Reconnect was single-shot for tab, absent for mic.** `openAudioWebSocket` took an
  `onReconnect` callback; mic was opened without one (`offscreen.js:67`), and the tab
  reconnect created a socket with no further reconnect handler (`:137-141`). One drop
  after the first reconnect = dead source for the rest of the meeting. Fixed 2 s delay,
  no backoff, no attempt counter, no distinction between transient drops and fatal
  backend close codes 4001/4002/4003 (auth/source/session), which would retry pointlessly.
  Chunks produced while a socket was down were dropped silently and uncounted.
- **One `wsStatus` for three sockets.** Tab WS, mic WS, and the background meeting WS all
  wrote the same `wsStatus` field (`background.js:46,82,91`; `offscreen.js:37,48`), so
  the UI could show "connected" while the mic socket was dead, or "reconnecting" for a
  healthy capture. `updateSessionState` (`background.js:27-33`) was a non-atomic
  read-modify-write, so concurrent patches from tab/mic/meeting sockets clobbered each
  other.
- **No track-ended handling.** If the Meet tab closed, capture was revoked, or the mic
  was unplugged, nothing listened for `track.onended`; state stayed "active" with silent
  sockets.
- **Consent gate was pre-checked in the sidepanel** (`sidepanel.html:51`
  `spConsentCheck checked`), so sidepanel Start required no actual confirmation, while
  the popup required it — inconsistent.
- **Sidepanel Start could fail on tabCapture invocation** with an opaque error:
  `getMediaStreamId` from a side panel that was never invoked on that tab can be
  rejected by Chrome; the raw message was shown with no remedy. Manifest also lacked the
  `tabs` permission, so reading tab URL/window from sidepanel/background relied on
  host-permission coverage only.
- **Transcript HTML injection:** sidepanel interpolated segment text into `innerHTML`
  unescaped (`sidepanel.js:62-71`).
- Minor: background 401 token-refresh retry dropped `output_language` from the start
  body (`background.js:233-243`); on start failure it set the error then
  `stopActiveRecordingSession` overwrote status, and popup never showed mic state,
  levels, or counters during recording. Offscreen document was created with reason
  `USER_MEDIA` only and a tab-only justification (`background.js:118-123`), although it
  also plays tab audio back. Recording itself already survived popup close (capture
  lives in the offscreen document, state in `chrome.storage.session`) — that part was
  sound and is preserved.

## Fix map (what changed)

- **Defaults + consent gate:** mic checkbox checked by default in popup and sidepanel;
  participant-consent checkbox unchecked by default in both; Start disabled/refused
  until consent is confirmed; background also refuses `START_CAPTURE_REQUEST` without
  `consentConfirmed: true`, and treats omitted `includeMic` as mic-on. Unchecking the
  mic is the only deliberate tab-only path.
- **Permission flow:** popup/sidepanel check real permission state with
  `navigator.permissions.query({name:"microphone"})` (storage flag only as fallback)
  **before** consuming a stream id or creating a backend session. If mic is on and
  permission is not granted, they open `mic_permission.html` and abort with a clear
  message. The permission page auto-requests on load, offers retry, distinguishes
  denied vs no-device, writes storage, broadcasts `MIC_PERMISSION_GRANTED`, and closes
  itself; popup/sidepanel listen to `storage.onChanged` and update live. The popup no
  longer calls `getUserMedia` itself.
- **Mic failure is loud, not silent:** if mic was requested and offscreen mic capture
  fails for any reason, the whole start aborts, tab capture is torn down, the backend
  session is stopped by background, and popup/sidepanel show
  "Microphone capture failed (...). Allow microphone access, or uncheck Include my
  microphone to record tab audio only." Mid-recording mic track end keeps tab recording
  but raises a persistent mic error banner.
- **True 16 kHz:** capture runs in an `AudioWorklet` (`pcm-worklet.js`) that downmixes
  all channels to mono and posts 4096-frame blocks. The offscreen document reads the
  **actual** `AudioContext.sampleRate` (context created at native rate, reported in UI
  state as `tabSampleRate`/`micSampleRate`) and resamples to exactly 16000 Hz with a
  stateful windowed-sinc resampler (`pcm-utils.js`, anti-aliased, phase-continuous
  across blocks, flushable at stop), then converts to PCM16LE and sends ~256 ms frames.
  Ratio 1 (context really at 16 kHz) passes through unmodified.
- **Audible tab, no double path:** tab source connects once to `destination`; the
  worklet taps through a zero-gain node. Mic worklet also only reaches a zero-gain node,
  never speakers. Mic constraints keep echo cancellation/noise suppression/AGC and
  mono, reducing speaker bleed into the mic track.
- **Per-source status:** independent tab/mic state — WS status, level (peak), audio
  status, sequence counter, chunks sent, bytes sent, dropped chunks, reconnect attempts,
  sample rate — patched to background at most every 500 ms (immediately on transitions),
  serialized in background to avoid clobbering, rendered as level bars + counters in
  popup and sidepanel. Meeting-WS status is separate (`meetingWsStatus`, mirrored to
  legacy `wsStatus` only from the meeting socket). `lastError`/`micError` clear on each
  new start.
- **Reconnect for both sources:** exponential backoff 1 s → 15 s cap, attempt counters,
  chunks dropped while down are counted, fatal close codes 4001/4002/4003 stop
  reconnecting and surface an error, `bufferedAmount` backpressure drops+counts instead
  of buffering unboundedly. Stop flushes the resampler tail before closing sockets.
- **Lifecycle:** track `onended` handled (tab end notifies background to stop the
  session cleanly; mic end raises mic error), offscreen survives popup close (unchanged
  architecture, now also the sole owner of both sockets), Stop works from popup and
  sidepanel, manifest gains `tabs` permission and version 1.2.0, transcript rendering
  escapes HTML, 401 retry resends the full start body.

## Tests run here

- `node --check` on every extension JS file; manifest parsed as JSON.
- Node unit tests (`~/workspace/meetinsight-fixed/test-pcm-utils.js`, 13 tests) over the
  extracted `pcm-utils.js`: PCM16 clipping/endianness, 48 kHz→16 kHz and 44.1 kHz→16 kHz
  resample length/DC/sine-frequency preservation, above-Nyquist attenuation, 16 kHz
  passthrough, chunk-boundary continuity (split input equals whole input), flush tail,
  level computation.
- Mocked-Chrome simulation (`~/workspace/meetinsight-fixed/test-offscreen-sim.js`,
  18 tests) driving the real `offscreen.js`: two sockets tagged `source=tab`/`source=mic`,
  48 kHz input produces 16 kHz-sized PCM frames on both, counters/levels/sequence rise,
  mic socket reconnects after a drop, stop closes sockets (1000) and tracks, mic denial
  aborts start with the explicit error and tears the tab socket down, explicit mic-off
  records tab only.
- HTML/JS wiring checked programmatically: every `getElementById` target exists in its
  page and every script `src` resolves to a real file. All extension JS is comment-free.
- Not testable in this environment (needs Mann's Chrome + a real Meet call): actual
  `AudioContext.sampleRate` on his hardware, permission prompt behaviour, tabCapture
  invocation from the side panel, audible playback, and end-to-end transcript quality.
  The UI now displays each source's real sample rate, levels, and chunk counters so the
  first live run is verifiable at a glance: both counters rising + mic level moving when
  he speaks = both sources reaching the backend.

## Residual risks / notes for other tracks

- Sequence numbers are client-side counters only; the backend wire protocol has no
  header. If the backend later wants gap detection, both sides must change together.
- Background meeting WebSocket lives in the MV3 service worker; Chrome may still kill an
  idle worker during long silences (state itself survives in `chrome.storage.session`,
  and capture in the offscreen document is unaffected).
- If the backend rejects the mic socket (e.g. token/session), start now aborts loudly
  instead of recording tab-only — intended, but worth knowing when debugging backend auth.


---

# MeetInsight AI — Frontend Audit (transcript visibility)

Scope: `frontend/` only, read as text. Backend read read-only for contracts:
`backend/app/main.py`, `backend/app/session_manager.py`. No `.env` read.

## Backend contracts (as found)

- Saved segment fields (`session_manager.py` `_handle_transcript`, ~L310–341):
  `segment_id, meeting_id, session_id, user_id, source, audio_source`
  (`mic`|`tab`), `speaker_id, speaker, diarization_confidence,
  identity_status, identity_confidence, addressee, addressee_status,
  addressee_confidence, mentioned_persons, attribution_status, text,
  original_text, translated_text, output_language, language, status`
  (`final`|`partial`), `timestamp` (HH:MM:SS), `start_time, end_time,
  offset_start, offset_end, created_at, is_final`.
  Mapping later adds `participant_id, participant_name, mapping_evidence`.
  There is **no** `isFinal`, `withinUserAttendance`, `recipient`, or
  `transcriptAvailable` field on a segment.
- `GET /meetings/{meeting_id}/transcript` (`main.py` ~L1166): returns
  `{meeting_id, segments}` for that exact `meeting_id` + session `user_id`.
  No sort, no `scope` handling (query param ignored), no `is_final` filter,
  `to_list(length=2000)` cap, and **any DB error is swallowed and returned
  as `segments: []`** — indistinguishable from "nothing saved".
- `GET /meetings/{id}/speakers` → `{speakers:[...]}` (cap 100, errors → `[]`).
  `GET /meetings/{id}/speakers/mappings` → `{mappings:[...]}` (cap 100,
  errors → `[]`). `POST /meetings/{id}/speakers/map`
  `{speaker_id, participant_id, participant_name, action: confirm|unmap}`;
  confirm returns the mapping doc, unmap returns only
  `{meeting_id, speaker_id, identity_status, identity_confidence}`
  (no `participant_name: null` field). Both broadcast `speaker.mapped`.
- `WS /ws/meetings/{meeting_id}` (`main.py` ~L1227): on connect sends only
  `{type:"connection.status", status:"connected"}` — **no replay/backfill**
  of already-saved segments. Live events: `transcript.final` /
  `transcript.partial` `{segment}`, `speaker.diarized`
  `{turns, reconciled:[{segment_id, speaker_id, diarization_confidence}],
  speakers}`, `speaker.mapped`, `transcription.status`,
  `diarization.status`, `recording.started/stopped`, `error`.
- There is **no** `GET /transcripts`, no `/recordings/{id}/stream|download`
  (only `GET /recordings`), and calendar/conference payloads never set
  `transcriptAvailable`/`speakerCount`/`language` per meeting.

## Root causes: why the whole transcript was not seen

1. **Meeting Details never fetched the transcript (primary cause).**
   `MeetingDetailsPage.jsx` Transcript tab was a static placeholder:
   "Saved transcript segments will load from GET /meetings/{id}/transcript."
   `transcriptService.getTranscript` was defined but called nowhere in
   `frontend/src`. Search box and Full/My-Attendance toggle were dead UI.
   Download called `downloadTranscriptText(meeting.title, [])` — always an
   empty `.txt`, which also made it look like nothing was saved.
2. **`transcriptAvailable` was structurally always false for real meetings.**
   `MeetingContext.normalizeConference` hardcodes `transcriptAvailable:false`;
   `normalizeEvent` reads `evt.transcriptAvailable`, which the calendar
   endpoints never send. So Details/Transcripts/Dashboard said
   "not yet available / No Transcript" regardless of saved segments, and
   completed meetings were labelled `transcriptionStatus:'completed'` by
   guesswork, not from data.
3. **Transcripts page never loaded any transcript.**
   `TranscriptsPage.jsx` only listed meetings from context (including
   meetings with no transcript), filtered on the invented `m.language`,
   and "Open Transcript" navigated to `/meetings/{id}` without
   `?tab=Transcript`, landing on Overview. `transcriptService.listTranscripts`
   pointed at nonexistent `GET /transcripts` and was unused.
4. **Live page had no backfill, so refresh/late-join showed nothing.**
   `LiveMeetingPage.jsx` started from `segments=[]` and only appended WS
   events; the WS sends no replay. Anything transcribed before the page
   opened (or before a reconnect) was invisible even though saved, and
   there was no link from live view to the saved transcript fetch.
5. **Meeting-id mismatch risk was invisible.**
   Frontend meeting ids are calendar `event_id` or `conf-{conferenceId}`;
   saved segments carry whatever `meeting_id` the recording session was
   started with, and the transcript endpoint matches it exactly. The UI
   never showed which id it queried, so an id mismatch presented as an
   empty transcript. Details also double-decoded the route id
   (`decodeURIComponent(id)` on an already-decoded `useParams` value).
6. **Preview/fake data in product paths.**
   `services/previewData.js` + `enterPreviewMode` ("Explore UI Preview")
   injected 5 invented meetings, two claiming `transcriptAvailable:true`
   with speaker counts, into the same Dashboard/Transcripts/Details paths
   as real data. Opening one showed the placeholder transcript, reinforcing
   "transcript not saved". Settings toggles and Recordings Play/Download
   buttons were also non-functional decoration (recordings derived from
   meetings, `recordingService` unused, its stream/download endpoints
   don't exist).
7. **Field mismatches in live rendering.**
   Partial styling checked `seg.isFinal` (backend: `is_final`/`status`), so
   partials never rendered as partial. "My Attendance" filtered on
   `seg.withinUserAttendance`, a field that does not exist, and backend
   ignores `?scope=` — the toggle silently did nothing. Language and
   mic/tab `source` were never shown; speaker_id was hidden whenever a
   participant name existed; recipient was shown as "Addressed to:" with
   no Speaker → Recipient pairing.
8. **Ordering/dedupe gaps.**
   Live segments were appended in arrival order, never sorted by
   `offset_start` (mic + tab streams interleave out of order). Dedupe keyed
   on `segment_id || id`; a segment missing both got `id: undefined` and
   collapsed into the first such segment. Saved transcript (backend
   unsorted, cap 2000) had no client sort/dedupe/count/truncation signal.
9. **Speaker mapping was half-wired.**
   `getSpeakerMappings`/`GET .../speakers` were never called, so existing
   mappings vanished on reload; detected speakers came only from live
   segments. Confirm/unmap errors were swallowed (`catch { // ignore }`),
   the participant picker was empty for conference meetings (participants
   `[]`) with no free-text alternative, and mapping existed only on the
   live page, not where the saved transcript is read.
10. **Export was lossy even if fed data.**
    `downloadTranscriptText` emitted only `[timestamp] speaker: text` —
    no recipient, language, source, speaker_id, offset; no JSON export.
11. **API/WS base could diverge.**
    `VITE_API_BASE_URL` and `VITE_WS_BASE_URL` were independent with
    localhost defaults; setting only the API base left WS on localhost.
    `api.js` spread `...options` after merged headers, so caller headers
    would replace the JSON content type.

## Fixes applied (frontend only)

- Shared `utils/transcript.js`: normalize backend fields, dedupe by
  `segment_id` (composite fallback key), sort by `offset_start`,
  Speaker → Recipient / language / source labels, search matching.
- Shared `components/TranscriptSegments.jsx` (renders **all** segments, no
  slice/pagination) and `components/SpeakerMappingPanel.jsx` (loads
  mappings + speakers, confirm/unmap via backend, free-text name fallback,
  errors surfaced).
- Meeting Details: fetches full saved transcript on mount (tries meeting
  id, then conferenceId, then route id; shows which id matched and the
  segment count, warns at the backend 2000 cap), renders it with search,
  TXT + JSON export of the full unfiltered transcript, mapping panel,
  honest loading/empty/error/retry states, works from a direct link even
  when meeting metadata is not in context, loads existing summary.
  Dead scope toggle removed (backend has no scope/attendance window).
- Transcripts: selecting a meeting loads and renders its full saved
  transcript inline with export; "Open" goes to `?tab=Transcript`;
  invented language filter removed.
- Live: backfills saved transcript on mount and merges with WS stream
  (deduped, offset-sorted), handles `error`/`connection.status`,
  correct `is_final` partials, language/source/recipient display,
  mapping panel, TXT/JSON export, real language list from segments.
- Preview mode and `previewData.js` deleted; no fake data in product paths.
- `api.js`: header merge fixed, trailing-slash-safe env base, WS base
  derived from API base when `VITE_WS_BASE_URL` is unset (localhost
  defaults kept). `transcriptService`: scope param and fake
  `/transcripts` removed, full-field TXT/JSON export.

## Remaining backend-side limits (not fixed here; frontend now surfaces them)

- Transcript endpoint cap 2000 segments, unsorted, errors returned as
  empty list; speakers/mappings cap 100 with same error swallowing.
  Frontend sorts/dedupes and flags a possible truncation at exactly 2000,
  but cannot distinguish DB-down from empty.
- No transcript list endpoint, so Transcripts page loads per meeting on
  selection rather than probing every meeting.
- `meeting_id` used at recording start must match the id the frontend
  queries (calendar event id / `conf-{conferenceId}` / conferenceId);
  frontend tries those three and reports which one matched.
- Recordings playback/download and Settings persistence have no backend
  endpoints; left as-is apart from this note (out of transcript scope).

