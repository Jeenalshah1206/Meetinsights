import os

try:
    from google import genai
    from google.genai import types
    GENAI_AVAILABLE = True
except ImportError:
    GENAI_AVAILABLE = False


def translate_text_sync(text, source_lang, target_lang):
    if not text or not target_lang or target_lang == "original":
        return None
    if source_lang and source_lang.lower().startswith(target_lang.lower()):
        return None
    if not GENAI_AVAILABLE:
        return None
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None
    target_name = "Hindi (Devanagari script)" if target_lang == "hi" else "English"
    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite"),
            contents=(
                f"Translate the following spoken transcript into {target_name}. "
                f"Output ONLY the translation, nothing else:\n\n{text}"
            ),
            config=types.GenerateContentConfig(temperature=0.0),
        )
        return (response.text or "").strip() or None
    except Exception:
        return None
