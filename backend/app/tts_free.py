"""Free Text-to-Speech service using edge-tts (no Google Cloud billing required)."""

import logging
import re
from typing import Literal

import edge_tts

logger = logging.getLogger(__name__)

EDGE_TTS_VOICES: dict[Literal["ta", "en"], str] = {
    "ta": "ta-IN-PallaviNeural",
    "en": "en-IN-NeerjaNeural",
}

TAMIL_CHAR_RE = re.compile(r"[\u0B80-\u0BFF]")
LATIN_CHAR_RE = re.compile(r"[A-Za-z]")
SPOKEN_CONTENT_RE = re.compile(r"[\u0B80-\u0BFFA-Za-z0-9]")
MIXED_TOKEN_RE = re.compile(r"[\u0B80-\u0BFF]+|[A-Za-z]+|[^\u0B80-\u0BFFA-Za-z]+")

MAX_CHARS_PER_CHUNK = 1800


class FreeTTSGenerationError(RuntimeError):
    """Raised when edge-tts fails to synthesize MP3 audio."""


def _rate_to_edge_string(speaking_rate: float) -> str:
    clamped = max(0.5, min(2.0, float(speaking_rate)))
    pct = round((clamped - 1.0) * 100)
    return f"{pct:+d}%"


def _split_sized(text: str, max_chars: int = MAX_CHARS_PER_CHUNK) -> list[str]:
    if len(text) <= max_chars:
        return [text]
    words = text.split()
    chunks: list[str] = []
    current = ""
    for word in words:
        if not current:
            current = word
        elif len(current) + 1 + len(word) <= max_chars:
            current = f"{current} {word}"
        else:
            chunks.append(current)
            current = word
    if current:
        chunks.append(current)
    return chunks


def _split_mixed_segments(
    text: str, default_lang: Literal["ta", "en"]
) -> list[tuple[Literal["ta", "en"], str]]:
    """Split text at sentence boundaries into ordered (lang, chunk) pairs.

    Splitting per sentence (rather than per inline word) keeps edge-tts fast (~1s)
    while routing Tamil sentences to ta-IN-PallaviNeural (which handles inline
    English tech terms naturally) and English sentences to en-IN-NeerjaNeural.
    """
    has_tamil = bool(TAMIL_CHAR_RE.search(text))
    has_latin = bool(LATIN_CHAR_RE.search(text))

    if has_tamil and not has_latin:
        return [("ta", c) for c in _split_sized(text)]
    if has_latin and not has_tamil:
        return [("en", c) for c in _split_sized(text)]
    if not has_tamil and not has_latin:
        return [(default_lang, c) for c in _split_sized(text)]

    sentences = re.findall(r"[^.!?\n]+[.!?]?", text) or [text]
    grouped: list[list[str]] = []

    for sentence in sentences:
        cleaned_sent = sentence.strip()
        if not cleaned_sent or not SPOKEN_CONTENT_RE.search(cleaned_sent):
            continue
        if TAMIL_CHAR_RE.search(cleaned_sent):
            seg_lang: Literal["ta", "en"] = "ta"
        elif LATIN_CHAR_RE.search(cleaned_sent):
            seg_lang = "en"
        else:
            seg_lang = default_lang

        if grouped and grouped[-1][0] == seg_lang and len(grouped[-1][1]) + 1 + len(cleaned_sent) <= MAX_CHARS_PER_CHUNK:
            grouped[-1][1] = f"{grouped[-1][1]} {cleaned_sent}"
        else:
            grouped.append([seg_lang, cleaned_sent])

    result: list[tuple[Literal["ta", "en"], str]] = []
    for lang_str, seg_text in grouped:
        typed_lang: Literal["ta", "en"] = "ta" if lang_str == "ta" else "en"
        for chunk in _split_sized(seg_text):
            if SPOKEN_CONTENT_RE.search(chunk):
                result.append((typed_lang, chunk))
    return result


class FreeEdgeTTSService:
    """Free MP3 speech synthesis via Microsoft Edge neural voices (edge-tts)."""

    @property
    def is_configured(self) -> bool:
        """edge-tts requires no billing or API credentials."""
        return True

    async def synthesize_mp3(
        self,
        text: str,
        language: Literal["ta", "en"],
        speaking_rate: float = 1.0,
    ) -> bytes:
        """Synthesize natural Tamil (ta-IN-PallaviNeural) or English (en-IN-NeerjaNeural) MP3 audio."""
        cleaned = text.strip()
        if not cleaned:
            raise FreeTTSGenerationError("Text for speech synthesis cannot be empty.")

        rate_str = _rate_to_edge_string(speaking_rate)
        segments = _split_mixed_segments(cleaned, language)
        if not segments:
            raise FreeTTSGenerationError("No speakable text found for audio synthesis.")

        audio_buffer = bytearray()
        for seg_lang, seg_text in segments:
            voice = EDGE_TTS_VOICES[seg_lang]
            try:
                communicate = edge_tts.Communicate(seg_text, voice, rate=rate_str)
                chunk_bytes = bytearray()
                async for item in communicate.stream():
                    if item.get("type") == "audio":
                        chunk_bytes.extend(item["data"])
            except Exception as exc:
                logger.exception(
                    "edge-tts synthesis failed for %s (%s): %s",
                    seg_lang,
                    voice,
                    type(exc).__name__,
                )
                raise FreeTTSGenerationError(
                    f"Unable to synthesize {seg_lang} audio right now. Please check internet access and try again."
                ) from exc

            if not chunk_bytes:
                raise FreeTTSGenerationError(
                    f"Speech synthesizer returned empty audio for {voice}."
                )
            audio_buffer.extend(chunk_bytes)

        return bytes(audio_buffer)
