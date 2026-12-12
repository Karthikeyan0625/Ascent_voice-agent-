"""Pydantic request and response schemas for the FastAPI endpoints."""

from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator


LanguagePreference = Literal["auto", "en", "ta"]


class ChatMessageItem(BaseModel):
    """Single message item in conversation history."""

    role: Literal["user", "assistant"]
    text: str = Field(..., min_length=1, max_length=4000)

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Message text cannot be blank.")
        return cleaned


class ChatRequest(BaseModel):
    """Payload sent from the frontend chat interface to /api/chat."""

    message: str = Field(..., min_length=1, max_length=4000)
    language: LanguagePreference = "auto"
    history: list[ChatMessageItem] = Field(default_factory=list, max_length=20)
    voice_mode: bool = False

    @field_validator("message")
    @classmethod
    def validate_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Message cannot be empty.")
        return cleaned


class ChatResponse(BaseModel):
    """Response returned by /api/chat."""

    reply: str
    detected_language: Literal["en", "ta"]
    model: str


class HealthResponse(BaseModel):
    """Health and readiness status (never exposes secrets)."""

    status: Literal["ok"]
    company: str
    gemini_configured: bool
    stt_configured: bool
    tts_configured: bool
    model: str
    course_count: int
    supported_languages: list[str]


class STTResponse(BaseModel):
    """Transcription returned by /api/stt."""

    transcript: str
    detected_language: Literal["en", "ta"]
    model: str


class TTSRequest(BaseModel):
    """Payload sent from the frontend to /api/tts."""

    text: str = Field(..., min_length=1, max_length=4000)
    language: Literal["en", "ta"]
    speaking_rate: float = Field(default=1.0, ge=0.5, le=2.0)

    @field_validator("text")
    @classmethod
    def validate_tts_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("TTS text cannot be empty.")
        return cleaned


class CoursesResponse(BaseModel):
    """Official Ascent AI Technologies knowledge base payload."""

    company: dict[str, Any]
    courses: list[dict[str, Any]]
    faqs: list[dict[str, Any]]
