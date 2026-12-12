"""Free Speech-to-Text transcription using the shared Google Gemini client."""

import logging
import re
from typing import Literal

from google.genai import types

from .config import Settings
from .gemini_client import (
    GeminiRateLimitError,
    call_with_single_retry,
    get_shared_gemini_client,
)
from .knowledge_base import load_knowledge_base
from .schemas import LanguagePreference

logger = logging.getLogger(__name__)

TAMIL_CHAR_PATTERN = re.compile(r"[\u0B80-\u0BFF]")


class STTNotConfiguredError(RuntimeError):
    """Raised when GEMINI_API_KEY is missing or unconfigured."""


class STTTranscriptionError(RuntimeError):
    """Raised when audio transcription fails."""


def _normalize_mime_type(raw_mime: str | None) -> str:
    if not raw_mime:
        return "audio/webm"
    base = raw_mime.split(";")[0].strip().lower()
    if base == "audio/x-wav":
        return "audio/wav"
    if not base.startswith("audio/"):
        return "audio/webm"
    return base


def _build_vocabulary_hints(settings: Settings) -> str:
    """Collect official Ascent AI course names and key technical terms as spelling hints."""
    kb = load_knowledge_base(settings.courses_file)
    course_names = [
        str(c.get("name") or c.get("title") or "").strip()
        for c in kb.get("courses", [])
        if c.get("name") or c.get("title")
    ]
    terms = [
        "Ascent AI Technologies",
        "Ascent AI",
        "Tiruchirappalli",
        "Trichy",
        "Python",
        "Machine Learning",
        "Deep Learning",
        "PyTorch",
        "Scikit-learn",
        "NumPy",
        "Pandas",
        "Flask",
        "Django",
        "PostgreSQL",
        "SQL",
        "LangChain",
        "RAG",
        "ChromaDB",
        "FAISS",
        "Pinecone",
        "LangGraph",
        "FastAPI",
        "Docker",
        "vLLM",
        "PEFT",
        "LoRA",
        "QLoRA",
        "Generative AI",
        "Prompt Engineering",
        "OWASP LLM",
        "Wazuh SIEM",
        "MITRE ATT&CK",
        "Streamlit",
    ]
    hints = course_names + terms
    return ", ".join(dict.fromkeys(h for h in hints if h))


def _build_stt_prompt(language: LanguagePreference, vocab_hints: str) -> str:
    if language == "ta":
        lang_hint = (
            "The speaker is expected to speak Tamil (or Tamil with English technical terms). "
            "Write all Tamil words strictly in Tamil Unicode script (தமிழ்) and keep English technical words in English script."
        )
    elif language == "en":
        lang_hint = (
            "The speaker is expected to speak English (Indian English accent possible). "
            "Transcribe accurately in English script."
        )
    else:
        lang_hint = (
            "The speaker may speak Tamil, English, or mixed Tamil-English. "
            "Write all spoken Tamil words strictly in Tamil Unicode script (தமிழ்), and keep spoken English words/terms in English script."
        )

    return (
        "Transcribe the spoken audio verbatim.\n"
        "Rules:\n"
        f"1. {lang_hint}\n"
        "2. Do NOT translate Tamil into English or English into Tamil.\n"
        "3. Do NOT transliterate Tamil into Latin/Roman script; always use proper Tamil Unicode script (தமிழ்).\n"
        f"4. Spelling hints for domain terms and course names (only use if actually spoken): {vocab_hints}\n"
        "5. Never invent, guess, or hallucinate words for unclear, noisy, or silent audio.\n"
        "6. Return ONLY the exact spoken transcript with normal punctuation—no commentary, labels, or quotes.\n"
        "7. If the audio is silent or contains no intelligible speech, return an empty response."
    )


class GeminiSTTService:
    """Backend Speech-to-Text service powered by the shared Gemini client."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._vocab_hints = _build_vocabulary_hints(settings)

    @property
    def is_configured(self) -> bool:
        return get_shared_gemini_client(self._settings) is not None

    def transcribe_audio(
        self,
        audio_bytes: bytes,
        mime_type: str | None,
        language: LanguagePreference = "auto",
    ) -> tuple[str, Literal["en", "ta"]]:
        """Transcribe recorded audio bytes into Tamil, English, or mixed text."""
        client = get_shared_gemini_client(self._settings)
        if client is None:
            raise STTNotConfiguredError(
                "Gemini API key is not configured on the backend."
            )

        if not audio_bytes:
            return "", "ta" if language == "ta" else "en"

        clean_mime = _normalize_mime_type(mime_type)
        prompt = _build_stt_prompt(language, self._vocab_hints)

        contents = [
            types.Part.from_bytes(data=audio_bytes, mime_type=clean_mime),
            prompt,
        ]
        config = types.GenerateContentConfig(
            temperature=0.0,
            max_output_tokens=512,
        )

        try:
            response = call_with_single_retry(
                lambda: client.models.generate_content(
                    model=self._settings.gemini_model,
                    contents=contents,
                    config=config,
                ),
                label="Gemini STT",
            )
        except GeminiRateLimitError:
            raise
        except Exception as exc:
            logger.exception("Gemini STT transcription failed: %s", type(exc).__name__)
            raise STTTranscriptionError(
                "Unable to transcribe speech right now. Please try speaking again."
            ) from exc

        transcript = (response.text or "").strip().strip('"').strip()
        if transcript.lower() in {"", "[silence]", "(silence)", "silence", "none", "[inaudible]"}:
            transcript = ""

        if TAMIL_CHAR_PATTERN.search(transcript):
            detected_lang: Literal["en", "ta"] = "ta"
        elif language == "ta" and transcript:
            detected_lang = "ta"
        else:
            detected_lang = "en"

        return transcript, detected_lang
