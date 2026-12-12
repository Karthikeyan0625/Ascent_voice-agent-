"""Google Cloud Text-to-Speech integration for Tamil (ta-IN) and English (en-IN)."""

import logging
import os
from pathlib import Path
from typing import Literal

import google.auth
from google.auth.exceptions import DefaultCredentialsError
from google.cloud import texttospeech

from .config import Settings

logger = logging.getLogger(__name__)


def _local_adc_file() -> Path:
    """Return the standard local gcloud Application Default Credentials file path."""
    if os.name == "nt":
        base = Path(os.getenv("APPDATA", "") or Path.home() / "AppData" / "Roaming")
        return base / "gcloud" / "application_default_credentials.json"
    config_dir = Path(os.getenv("CLOUDSDK_CONFIG", "") or Path.home() / ".config" / "gcloud")
    return config_dir / "application_default_credentials.json"


def _running_in_gcp_runtime() -> bool:
    return bool(
        os.getenv("K_SERVICE")
        or os.getenv("GAE_ENV")
        or os.getenv("GCE_METADATA_HOST")
    )

TTS_LANGUAGE_CODES: dict[Literal["ta", "en"], str] = {
    "ta": "ta-IN",
    "en": "en-IN",
}

MAX_UTF8_BYTES_PER_REQUEST = 4200


class TTSNotConfiguredError(RuntimeError):
    """Raised when Google Cloud TTS credentials are missing or invalid."""


class TTSGenerationError(RuntimeError):
    """Raised when Google Cloud TTS synthesis fails."""


def _chunk_utf8_text(text: str, max_bytes: int = MAX_UTF8_BYTES_PER_REQUEST) -> list[str]:
    """Split text into chunks safely below Google Cloud TTS's 5,000-byte limit."""
    if len(text.encode("utf-8")) <= max_bytes:
        return [text]

    words = text.split()
    chunks: list[str] = []
    current_words: list[str] = []
    current_bytes = 0

    for word in words:
        word_bytes = len(word.encode("utf-8"))
        space_bytes = 1 if current_words else 0
        if current_bytes + space_bytes + word_bytes <= max_bytes:
            current_words.append(word)
            current_bytes += space_bytes + word_bytes
        else:
            if current_words:
                chunks.append(" ".join(current_words))
            current_words = [word]
            current_bytes = word_bytes

    if current_words:
        chunks.append(" ".join(current_words))
    return chunks


class GoogleCloudTTSService:
    """Backend-only Google Cloud Text-to-Speech wrapper producing MP3 audio."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client: texttospeech.TextToSpeechClient | None = None
        self._voice_cache: dict[str, str] = {}

    @property
    def is_configured(self) -> bool:
        """Return True if Google Cloud credentials / ADC are discoverable without stalling on metadata probes."""
        gac = self._settings.google_application_credentials
        if gac:
            return Path(gac).is_file()
        if _local_adc_file().is_file():
            return True
        if not _running_in_gcp_runtime():
            return False
        try:
            google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
            return True
        except DefaultCredentialsError:
            return False
        except Exception:
            return False

    def _get_client(self) -> texttospeech.TextToSpeechClient:
        if self._client is not None:
            return self._client
        gac = self._settings.google_application_credentials
        if gac and not Path(gac).is_file():
            raise TTSNotConfiguredError(
                "GOOGLE_APPLICATION_CREDENTIALS file was not found on the backend."
            )
        if not gac and not _local_adc_file().is_file() and not _running_in_gcp_runtime():
            raise TTSNotConfiguredError(
                "Google Cloud Text-to-Speech credentials are not configured on the backend."
            )
        try:
            self._client = texttospeech.TextToSpeechClient()
        except DefaultCredentialsError as exc:
            raise TTSNotConfiguredError(
                "Google Cloud Text-to-Speech credentials are not configured on the backend."
            ) from exc
        except Exception as exc:
            logger.exception("Failed to initialize Google Cloud TTS client: %s", type(exc).__name__)
            raise TTSNotConfiguredError(
                "Unable to initialize Google Cloud Text-to-Speech client."
            ) from exc
        return self._client

    def _pick_voice_name(
        self,
        client: texttospeech.TextToSpeechClient,
        language: Literal["ta", "en"],
        language_code: str,
    ) -> str | None:
        override = (
            self._settings.tts_voice_ta
            if language == "ta"
            else self._settings.tts_voice_en
        )
        if override:
            return override

        if language_code in self._voice_cache:
            return self._voice_cache[language_code]

        try:
            response = client.list_voices(language_code=language_code)
            names = [
                voice.name
                for voice in response.voices
                if language_code.lower()
                in [code.lower() for code in voice.language_codes]
            ]
            # Prefer Neural2, then Wavenet, then Standard (all support speaking_rate cleanly).
            for tier in ("Neural2", "Wavenet", "Standard"):
                matches = sorted(n for n in names if tier in n)
                if matches:
                    self._voice_cache[language_code] = matches[0]
                    return matches[0]
            if names:
                chosen = sorted(names)[0]
                self._voice_cache[language_code] = chosen
                return chosen
        except Exception as exc:
            logger.warning(
                "Could not list voices for %s (%s); falling back to locale selection.",
                language_code,
                type(exc).__name__,
            )
        return None

    def synthesize_mp3(
        self,
        text: str,
        language: Literal["ta", "en"],
        speaking_rate: float = 1.0,
    ) -> bytes:
        """Synthesize natural Tamil (ta-IN) or Indian English (en-IN) MP3 audio."""
        cleaned = text.strip()
        if not cleaned:
            raise TTSGenerationError("Text for speech synthesis cannot be empty.")

        client = self._get_client()
        language_code = TTS_LANGUAGE_CODES[language]
        voice_name = self._pick_voice_name(client, language, language_code)

        if voice_name:
            voice_params = texttospeech.VoiceSelectionParams(
                language_code=language_code,
                name=voice_name,
            )
        else:
            voice_params = texttospeech.VoiceSelectionParams(
                language_code=language_code,
                ssml_gender=texttospeech.SsmlVoiceGender.FEMALE,
            )

        clamped_rate = max(0.5, min(2.0, float(speaking_rate)))
        audio_config = texttospeech.AudioConfig(
            audio_encoding=texttospeech.AudioEncoding.MP3,
            speaking_rate=clamped_rate,
        )

        audio_parts: list[bytes] = []
        for chunk in _chunk_utf8_text(cleaned):
            synthesis_input = texttospeech.SynthesisInput(text=chunk)
            try:
                response = client.synthesize_speech(
                    input=synthesis_input,
                    voice=voice_params,
                    audio_config=audio_config,
                )
            except DefaultCredentialsError as exc:
                raise TTSNotConfiguredError(
                    "Google Cloud Text-to-Speech credentials are not configured on the backend."
                ) from exc
            except Exception as exc:
                logger.exception(
                    "Google Cloud TTS synthesis failed for %s: %s",
                    language_code,
                    type(exc).__name__,
                )
                raise TTSGenerationError(
                    f"Unable to synthesize {language_code} audio right now. Please verify Google Cloud TTS setup."
                ) from exc

            if not response.audio_content:
                raise TTSGenerationError("Google Cloud TTS returned empty audio.")
            audio_parts.append(response.audio_content)

        return b"".join(audio_parts)
