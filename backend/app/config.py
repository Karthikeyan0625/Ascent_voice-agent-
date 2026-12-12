"""Application configuration loaded securely on the backend only."""

from dataclasses import dataclass
import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"
COURSES_FILE = BACKEND_DIR / "data" / "courses.json"

# Load backend/.env if present; existing OS environment variables take precedence.
load_dotenv(BACKEND_DIR / ".env")


def _resolve_credentials_path(raw_path: str) -> str:
    """Resolve relative GOOGLE_APPLICATION_CREDENTIALS paths against backend/ or project root."""
    cleaned = raw_path.strip()
    if not cleaned:
        return ""

    candidate = Path(os.path.expandvars(cleaned)).expanduser()
    if not candidate.is_absolute():
        backend_candidate = (BACKEND_DIR / candidate).resolve()
        root_candidate = (PROJECT_ROOT / candidate).resolve()
        if backend_candidate.exists():
            candidate = backend_candidate
        elif root_candidate.exists():
            candidate = root_candidate
        else:
            candidate = backend_candidate

    resolved = str(candidate)
    if candidate.exists():
        os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = resolved
    return resolved


@dataclass(frozen=True)
class Settings:
    """Immutable backend configuration settings."""

    gemini_api_key: str
    gemini_model: str
    app_env: str
    cors_origins: tuple[str, ...]
    courses_file: Path
    frontend_dir: Path
    google_application_credentials: str
    tts_voice_ta: str
    tts_voice_en: str

    @property
    def is_gemini_configured(self) -> bool:
        """Return True when a non-placeholder Gemini API key is configured."""
        key = self.gemini_api_key.strip()
        return bool(key) and key != "your_google_gemini_api_key_here"


def _parse_cors_origins(raw: str) -> tuple[str, ...]:
    origins = [item.strip() for item in raw.split(",") if item.strip()]
    return tuple(origins) if origins else ("http://127.0.0.1:8000", "http://localhost:8000")


def get_settings() -> Settings:
    """Read fresh settings from environment variables."""
    resolved_gac = _resolve_credentials_path(
        os.getenv("GOOGLE_APPLICATION_CREDENTIALS", "")
    )
    return Settings(
        gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash",
        app_env=os.getenv("APP_ENV", "development").strip(),
        cors_origins=_parse_cors_origins(
            os.getenv(
                "CORS_ORIGINS",
                "http://127.0.0.1:8000,http://localhost:8000,http://127.0.0.1:5500,http://localhost:5500",
            )
        ),
        courses_file=COURSES_FILE,
        frontend_dir=FRONTEND_DIR,
        google_application_credentials=resolved_gac,
        tts_voice_ta=os.getenv("GOOGLE_TTS_VOICE_TA", "").strip(),
        tts_voice_en=os.getenv("GOOGLE_TTS_VOICE_EN", "").strip(),
    )
