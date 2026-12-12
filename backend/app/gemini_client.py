"""Shared Google Gemini client, error classification, and retry helpers."""

import logging
import time
from typing import Callable, TypeVar

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from .config import Settings

logger = logging.getLogger(__name__)

T = TypeVar("T")

_SHARED_CLIENT: genai.Client | None = None
_SHARED_CLIENT_KEY: str = ""


class GeminiRateLimitError(RuntimeError):
    """Raised when Gemini returns HTTP 429 / RESOURCE_EXHAUSTED."""


def get_shared_gemini_client(settings: Settings) -> genai.Client | None:
    """Return a single cached genai.Client reused across chat and STT services."""
    global _SHARED_CLIENT, _SHARED_CLIENT_KEY
    if not settings.is_gemini_configured:
        return None
    if _SHARED_CLIENT is None or _SHARED_CLIENT_KEY != settings.gemini_api_key:
        _SHARED_CLIENT = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(
                timeout=60000,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )
        _SHARED_CLIENT_KEY = settings.gemini_api_key
    return _SHARED_CLIENT


def is_rate_limit_exception(exc: Exception) -> bool:
    """Detect HTTP 429 / RESOURCE_EXHAUSTED from google-genai exceptions."""
    code = getattr(exc, "code", None)
    if code == 429:
        return True
    msg = str(exc).upper()
    return "429" in msg or "RESOURCE_EXHAUSTED" in msg


def is_transient_exception(exc: Exception) -> bool:
    """Detect temporary upstream/network failures eligible for a single quick retry."""
    if is_rate_limit_exception(exc):
        return False
    code = getattr(exc, "code", None)
    if code in {408, 500, 502, 503, 504}:
        return True
    if isinstance(exc, (TimeoutError, ConnectionError, OSError)):
        return True
    if isinstance(exc, genai_errors.ServerError):
        return True
    msg = str(exc).lower()
    return any(
        token in msg
        for token in ("timed out", "timeout", "temporarily unavailable", "503", "502", "500")
    )


def call_with_single_retry(operation: Callable[[], T], label: str) -> T:
    """Execute a Gemini API call, retrying once on transient failures."""
    try:
        return operation()
    except Exception as exc:
        if is_rate_limit_exception(exc):
            raise GeminiRateLimitError(
                "AI service rate limit reached (429). Please wait a few seconds and try again."
            ) from exc
        if not is_transient_exception(exc):
            raise
        logger.warning("%s transient failure (%s); retrying once...", label, type(exc).__name__)
        time.sleep(0.4)
        try:
            return operation()
        except Exception as retry_exc:
            if is_rate_limit_exception(retry_exc):
                raise GeminiRateLimitError(
                    "AI service rate limit reached (429). Please wait a few seconds and try again."
                ) from retry_exc
            raise
