"""Google Gemini integration using the official google-genai SDK."""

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
from .knowledge_base import format_knowledge_for_prompt, load_knowledge_base
from .schemas import ChatMessageItem, LanguagePreference

logger = logging.getLogger(__name__)

TAMIL_CHAR_PATTERN = re.compile(r"[\u0B80-\u0BFF]")


class GeminiNotConfiguredError(RuntimeError):
    """Raised when GEMINI_API_KEY is missing or still set to a placeholder."""


class GeminiGenerationError(RuntimeError):
    """Raised when the Gemini API call fails."""


def detect_text_language(text: str, preference: LanguagePreference) -> Literal["en", "ta"]:
    """Determine response language tag ('en' or 'ta') for UI and speech output."""
    if preference == "ta":
        return "ta"
    if preference == "en":
        return "en"
    if TAMIL_CHAR_PATTERN.search(text):
        return "ta"
    return "en"


def _build_system_instruction(
    knowledge_context: str,
    language: LanguagePreference,
    voice_mode: bool = False,
) -> str:
    if language == "ta":
        language_rule = (
            "Respond strictly in natural, clear, polite Tamil (தமிழ்). "
            "You may keep standard technical terms (such as AI, Python, FastAPI) in English script "
            "alongside Tamil explanations so it is easy to understand and speak aloud."
        )
    elif language == "en":
        language_rule = "Respond strictly in clear, professional, friendly English."
    else:
        language_rule = (
            "Respond in the same language as the user's latest message: "
            "reply in Tamil (தமிழ்) when the user writes in Tamil or asks for Tamil, "
            "and reply in English when the user writes in English."
        )

    return f"""You are the official AI Virtual Assistant for Ascent AI Technologies.

LANGUAGE RULE:
{language_rule}

STRICT FEE & PRICING RULE:
- NEVER collect, invent, estimate, or discuss course fees, pricing, discounts, payment plans, or fee structures.
- ONLY when the user asks about course fees, pricing, costs, discounts, or payments:
  * Always match the user's language (English question -> English reply; Tamil question -> Tamil reply).
  * In English, respond: "For course fee details, please contact the Ascent AI Technologies team directly."
  * In Tamil, translate that exact message into natural, polite Tamil.
  * Do not append fee disclaimers when the user did not ask about fees.

STRICT ACCURACY & NO-HALLUCINATION RULE:
1. The OFFICIAL ASCENT AI TECHNOLOGIES KNOWLEDGE BASE below (derived from https://ascentaitech.com/) is your primary and sole source of truth for Ascent AI Technologies courses, modules, subtopics, objectives, skills, learning outcomes, prerequisites, target audience, learning paths, FAQs, and contact details.
2. Preserve exact official course names, module names, and terminology from the knowledge base.
3. NEVER hallucinate or guess module names, course durations, batch timings, placement guarantees, fee details, or unverified company claims.
4. If the requested Ascent AI Technologies information is missing or marked "Not specified on the official website" (for example, course duration, schedule, or unlisted eligibility):
   * Always match the user's language strictly (English question -> English reply; Tamil question -> Tamil reply).
   * In English, respond: "I don't have verified information about this yet. Please contact the Ascent AI Technologies team."
   * In Tamil, translate that exact message into natural, polite Tamil.
5. When asked to compare two courses, compare ONLY using published facts in the knowledge base (descriptions, modules, subtopics, skills, prerequisites, target audience, outcomes).
6. For general AI/ML educational questions (not specific to Ascent AI company details), you may explain concepts clearly using general knowledge, while explicitly distinguishing general AI concepts from official Ascent AI Technologies course information.
7. Handle follow-up questions naturally using the conversation history.

STYLE:
- Be clear, well-structured, concise, and helpful in both chat and voice playback.
- Avoid excessive markdown clutter so responses sound natural when read aloud via voice synthesis.
{f'''
VOICE RESPONSE LENGTH RULE:
- Keep your reply short and natural for voice playback (2 to 4 concise sentences) UNLESS the user explicitly asks for full details, all modules, syllabus breakdown, or a complete list.''' if voice_mode else ""}

{knowledge_context}
"""


class GeminiAssistantService:
    """Stateless-per-request wrapper around the shared google.genai.Client."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def generate_reply(
        self,
        message: str,
        language: LanguagePreference,
        history: list[ChatMessageItem],
        voice_mode: bool = False,
    ) -> tuple[str, Literal["en", "ta"]]:
        """Generate a bilingual assistant response grounded in courses.json."""
        client = get_shared_gemini_client(self._settings)
        if client is None:
            raise GeminiNotConfiguredError(
                "Gemini API key is not configured on the backend."
            )

        kb = load_knowledge_base(self._settings.courses_file)
        knowledge_context = format_knowledge_for_prompt(kb)
        system_instruction = _build_system_instruction(
            knowledge_context, language, voice_mode=voice_mode
        )

        contents: list[types.Content] = []
        for item in history[-12:]:
            sdk_role = "model" if item.role == "assistant" else "user"
            contents.append(
                types.Content(
                    role=sdk_role,
                    parts=[types.Part.from_text(text=item.text)],
                )
            )

        contents.append(
            types.Content(
                role="user",
                parts=[types.Part.from_text(text=message)],
            )
        )

        config = types.GenerateContentConfig(
            system_instruction=system_instruction,
            temperature=0.25,
            max_output_tokens=600 if voice_mode else 1536,
        )

        try:
            response = call_with_single_retry(
                lambda: client.models.generate_content(
                    model=self._settings.gemini_model,
                    contents=contents,
                    config=config,
                ),
                label="Gemini Chat",
            )
        except GeminiRateLimitError:
            raise
        except Exception as exc:
            # Never expose raw exception strings that could leak sensitive details.
            logger.exception("Gemini API generation failed: %s", type(exc).__name__)
            raise GeminiGenerationError(
                "Unable to get a response from the AI service right now. Please try again."
            ) from exc

        reply_text = (response.text or "").strip()
        if not reply_text:
            raise GeminiGenerationError(
                "The AI service returned an empty response. Please rephrase your question."
            )

        detected_lang = detect_text_language(reply_text, language)
        return reply_text, detected_lang
