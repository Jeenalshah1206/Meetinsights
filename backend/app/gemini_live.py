import asyncio
import os

try:
    from google import genai
    from google.genai import types
    GENAI_AVAILABLE = True
except ImportError:
    GENAI_AVAILABLE = False


class GeminiLiveTranscriber:
    def __init__(self, on_transcript, on_status, on_error):
        self.on_transcript = on_transcript
        self.on_status = on_status
        self.on_error = on_error
        self._stop_event = asyncio.Event()
        self._audio_queue = asyncio.Queue(maxsize=100)
        self.dropped_chunks = 0

    def enqueue_audio(self, pcm_bytes):
        if self._stop_event.is_set() or not pcm_bytes:
            return
        if self._audio_queue.full():
            try:
                self._audio_queue.get_nowait()
                self.dropped_chunks += 1
            except asyncio.QueueEmpty:
                pass
        try:
            self._audio_queue.put_nowait(pcm_bytes)
        except asyncio.QueueFull:
            self.dropped_chunks += 1

    async def stop(self):
        self._stop_event.set()
        while True:
            try:
                self._audio_queue.put_nowait(None)
                break
            except asyncio.QueueFull:
                try:
                    self._audio_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break

    async def run(self):
        if not GENAI_AVAILABLE:
            await self.on_status("unavailable")
            await self.on_error("google-genai SDK is not installed.")
            return
        api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
        if not api_key:
            await self.on_status("missing_api_key")
            await self.on_error("GEMINI_API_KEY is not configured in backend/.env.")
            return
        client = genai.Client(api_key=api_key)
        config = types.LiveConnectConfig(
            response_modalities=["TEXT"],
            input_audio_transcription=types.AudioTranscriptionConfig(),
            system_instruction=(
                "You are a verbatim speech-to-text transcriber. Transcribe spoken "
                "English, Hindi, and Hinglish accurately in the original spoken "
                "language. Do not translate."
            ),
        )
        model = os.getenv("GEMINI_LIVE_MODEL", "gemini-2.5-flash-native-audio-preview-12-2025")
        try:
            await self.on_status("connecting")
            async with client.aio.live.connect(model=model, config=config) as session:
                await self.on_status("active")

                async def send_loop():
                    while not self._stop_event.is_set():
                        chunk = await self._audio_queue.get()
                        if chunk is None:
                            break
                        await session.send_realtime_input(
                            audio=types.Blob(data=chunk, mime_type="audio/pcm;rate=16000")
                        )

                async def receive_loop():
                    while not self._stop_event.is_set():
                        async for response in session.receive():
                            if self._stop_event.is_set():
                                break
                            content = getattr(response, "server_content", None)
                            if not content:
                                continue
                            transcription = getattr(content, "input_transcription", None)
                            if transcription and getattr(transcription, "text", None):
                                await self.on_transcript(
                                    transcription.text,
                                    bool(getattr(content, "turn_complete", False)),
                                    "auto",
                                )

                await asyncio.gather(send_loop(), receive_loop())
        except Exception as exc:
            await self.on_status("error")
            await self.on_error(f"Gemini Live error: {exc}")
        finally:
            await self.on_status("stopped")
