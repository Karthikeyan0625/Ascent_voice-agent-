"""FastAPI entrypoint for the Ascent AI Technologies Virtual Assistant."""

import logging
import time

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import get_settings
from .gemini_client import GeminiRateLimitError
from .gemini_service import (
    GeminiAssistantService,
    GeminiGenerationError,
    GeminiNotConfiguredError,
)

logger = logging.getLogger(__name__)
from .knowledge_base import load_knowledge_base
from .schemas import (
    ChatRequest,
    ChatResponse,
    CoursesResponse,
    HealthResponse,
    LanguagePreference,
    STTResponse,
    TTSRequest,
)
from .stt_service import (
    GeminiSTTService,
    STTNotConfiguredError,
    STTTranscriptionError,
)
from .tts_free import FreeEdgeTTSService, FreeTTSGenerationError

MAX_STT_AUDIO_BYTES = 10 * 1024 * 1024  # 10 MB cap


def create_app() -> FastAPI:
    """Create and configure the FastAPI application."""
    settings = get_settings()

    app = FastAPI(
        title="Ascent AI Technologies Virtual Assistant API",
        version="1.0.0",
        description="Secure backend API for Ascent AI Technologies bilingual chatbot.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

    if settings.app_env == "development":
        @app.middleware("http")
        async def disable_dev_static_cache(request, call_next):
            response = await call_next(request)
            if request.url.path == "/" or request.url.path.startswith(("/js/", "/css/")):
                response.headers["Cache-Control"] = "no-cache"
            return response

    assistant_service = GeminiAssistantService(settings)
    stt_service = GeminiSTTService(settings)
    tts_service = FreeEdgeTTSService()

    @app.get("/api/health", response_model=HealthResponse)
    async def health_check() -> HealthResponse:
        kb = load_knowledge_base(settings.courses_file)
        return HealthResponse(
            status="ok",
            company=kb["company"].get("name", "Ascent AI Technologies"),
            gemini_configured=settings.is_gemini_configured,
            stt_configured=stt_service.is_configured,
            tts_configured=tts_service.is_configured,
            model=settings.gemini_model,
            course_count=len(kb["courses"]),
            supported_languages=["en", "ta"],
        )

    @app.get("/api/courses", response_model=CoursesResponse)
    async def get_courses() -> CoursesResponse:
        kb = load_knowledge_base(settings.courses_file)
        return CoursesResponse(
            company=kb["company"],
            courses=kb["courses"],
            faqs=kb["faqs"],
        )

    @app.post("/api/chat", response_model=ChatResponse)
    async def chat(payload: ChatRequest) -> ChatResponse:
        t0 = time.perf_counter()
        try:
            reply, detected_language = await run_in_threadpool(
                assistant_service.generate_reply,
                payload.message,
                payload.language,
                payload.history,
                payload.voice_mode,
            )
        except GeminiRateLimitError as exc:
            logger.warning("[TIMING] /api/chat 429 ms=%.1f", (time.perf_counter() - t0) * 1000)
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        except GeminiNotConfiguredError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except GeminiGenerationError as exc:
            logger.warning("[TIMING] /api/chat 502 ms=%.1f", (time.perf_counter() - t0) * 1000)
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        logger.info(
            "[TIMING] /api/chat 200 ms=%.1f lang=%s voice_mode=%s chars=%d",
            (time.perf_counter() - t0) * 1000,
            detected_language,
            payload.voice_mode,
            len(reply),
        )
        return ChatResponse(
            reply=reply,
            detected_language=detected_language,
            model=settings.gemini_model,
        )

    @app.post("/api/stt", response_model=STTResponse)
    async def transcribe_speech(
        audio: UploadFile = File(...),
        language: LanguagePreference = Form("auto"),
    ) -> STTResponse:
        t0 = time.perf_counter()
        audio_bytes = await audio.read()
        if not audio_bytes:
            raise HTTPException(status_code=400, detail="Audio recording is empty.")
        if len(audio_bytes) > MAX_STT_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="Audio recording is too large.")

        try:
            transcript, detected_language = await run_in_threadpool(
                stt_service.transcribe_audio,
                audio_bytes,
                audio.content_type,
                language,
            )
        except GeminiRateLimitError as exc:
            logger.warning("[TIMING] /api/stt 429 ms=%.1f", (time.perf_counter() - t0) * 1000)
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        except STTNotConfiguredError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except STTTranscriptionError as exc:
            logger.warning("[TIMING] /api/stt 502 ms=%.1f", (time.perf_counter() - t0) * 1000)
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        logger.info(
            "[TIMING] /api/stt 200 ms=%.1f bytes=%d lang=%s chars=%d",
            (time.perf_counter() - t0) * 1000,
            len(audio_bytes),
            detected_language,
            len(transcript),
        )
        return STTResponse(
            transcript=transcript,
            detected_language=detected_language,
            model=settings.gemini_model,
        )

    @app.post("/api/tts")
    async def synthesize_speech(payload: TTSRequest) -> Response:
        t0 = time.perf_counter()
        try:
            audio_bytes = await tts_service.synthesize_mp3(
                payload.text,
                payload.language,
                payload.speaking_rate,
            )
        except FreeTTSGenerationError as exc:
            logger.warning("[TIMING] /api/tts 502 ms=%.1f", (time.perf_counter() - t0) * 1000)
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        logger.info(
            "[TIMING] /api/tts 200 ms=%.1f lang=%s chars=%d bytes=%d",
            (time.perf_counter() - t0) * 1000,
            payload.language,
            len(payload.text),
            len(audio_bytes),
        )
        return Response(
            content=audio_bytes,
            media_type="audio/mpeg",
            headers={"Cache-Control": "no-store"},
        )

    # Serve the static frontend from the same origin when present.
    frontend_dir = settings.frontend_dir
    if frontend_dir.exists():
        assets_dir = frontend_dir / "assets"
        css_dir = frontend_dir / "css"
        js_dir = frontend_dir / "js"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")
        if css_dir.exists():
            app.mount("/css", StaticFiles(directory=css_dir), name="css")
        if js_dir.exists():
            app.mount("/js", StaticFiles(directory=js_dir), name="js")

        @app.get("/", include_in_schema=False)
        async def serve_index() -> FileResponse:
            return FileResponse(frontend_dir / "index.html")

    return app


app = create_app()
