/**
 * VoiceManager for Ascent AI Technologies Virtual Assistant.
 * - Speech-to-Text (STT): MediaRecorder + Gemini /api/stt (via stt.js)
 * - Text-to-Speech (TTS): Sentence-queued Edge TTS /api/tts -> MP3
 */

import { fetchTtsAudio } from "./api.js";
import { RecorderSTT } from "./stt.js";

const TAMIL_CHAR_RE = /[\u0B80-\u0BFF]/;
const LATIN_CHAR_RE = /[A-Za-z]/;
const SPOKEN_CONTENT_RE = /[\u0B80-\u0BFFA-Za-z0-9]/;
const MIXED_SCRIPT_TOKEN_RE = /[\u0B80-\u0BFF]+|[A-Za-z]+|[^\u0B80-\u0BFFA-Za-z]+/g;

/**
 * Detect whether text contains Tamil script ('ta') or defaults to English ('en').
 */
export function detectTextLanguage(text) {
  if (typeof text === "string" && TAMIL_CHAR_RE.test(text)) {
    return "ta";
  }
  return "en";
}

/**
 * Remove markdown formatting while preserving Tamil Unicode characters and punctuation.
 */
export function cleanTextForSpeech(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitIntoSizedChunks(text, maxLength) {
  if (text.length <= maxLength) {
    return [text];
  }
  const words = text.split(/\s+/);
  const chunks = [];
  let current = "";
  for (const word of words) {
    if (!word) continue;
    if (!current) {
      current = word;
    } else if (`${current} ${word}`.length <= maxLength) {
      current = `${current} ${word}`;
    } else {
      chunks.push(current);
      current = word;
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Split text into individual sentences for low-latency TTS queueing.
 * The first sentence is synthesized immediately so spoken playback begins ASAP,
 * while remaining sentences are queued behind it.
 *
 * @param {string} rawText
 * @param {string} languageHint
 * @returns {Array<{ lang: "ta" | "en", text: string }>}
 */
export function splitSentencesForTTS(rawText, languageHint = "auto") {
  const cleaned = cleanTextForSpeech(rawText);
  if (!cleaned) return [];

  const rawSentences = cleaned.match(/[^.!?।\n]+[.!?।]?/g) || [cleaned];
  const queue = [];

  for (const sentence of rawSentences) {
    const trimmed = sentence.trim();
    if (!trimmed || !SPOKEN_CONTENT_RE.test(trimmed)) continue;

    const lang =
      TAMIL_CHAR_RE.test(trimmed)
        ? "ta"
        : LATIN_CHAR_RE.test(trimmed)
          ? "en"
          : languageHint === "ta"
            ? "ta"
            : "en";

    for (const chunk of splitIntoSizedChunks(trimmed, 240)) {
      if (SPOKEN_CONTENT_RE.test(chunk)) {
        queue.push({ lang, text: chunk });
      }
    }
  }
  return queue;
}

/**
 * Split mixed Tamil and English text into ordered script-specific segments.
 */
export function splitTextByLanguage(rawText, maxSegmentLength = 600) {
  const cleaned = cleanTextForSpeech(rawText);
  if (!cleaned) return [];

  const sentences = cleaned.match(/[^.!?।\n]+[.!?।]?/g) || [cleaned];
  const mergedSegments = [];

  const pushToken = (lang, tokenText) => {
    const trimmed = tokenText.trim();
    if (!trimmed) return;
    const prev = mergedSegments[mergedSegments.length - 1];
    if (prev && prev.lang === lang) {
      const needsSpace = !/^[,.;:!?।\-]+$/.test(trimmed) && !prev.text.endsWith("-");
      prev.text = needsSpace ? `${prev.text} ${trimmed}` : `${prev.text}${trimmed}`;
    } else {
      mergedSegments.push({ lang, text: trimmed });
    }
  };

  for (const sentence of sentences) {
    const words = sentence.trim().split(/\s+/).filter(Boolean);
    const classifiedTokens = [];

    for (const word of words) {
      const hasTamil = TAMIL_CHAR_RE.test(word);
      const hasLatin = LATIN_CHAR_RE.test(word);

      if (hasTamil && hasLatin) {
        const subParts = word.match(MIXED_SCRIPT_TOKEN_RE) || [word];
        for (const sub of subParts) {
          if (TAMIL_CHAR_RE.test(sub)) {
            classifiedTokens.push({ lang: "ta", text: sub });
          } else if (LATIN_CHAR_RE.test(sub)) {
            classifiedTokens.push({ lang: "en", text: sub });
          } else {
            classifiedTokens.push({ lang: null, text: sub });
          }
        }
      } else if (hasTamil) {
        classifiedTokens.push({ lang: "ta", text: word });
      } else if (hasLatin) {
        classifiedTokens.push({ lang: "en", text: word });
      } else {
        classifiedTokens.push({ lang: null, text: word });
      }
    }

    for (let i = 0; i < classifiedTokens.length; i += 1) {
      const tok = classifiedTokens[i];
      let lang = tok.lang;
      if (!lang) {
        const prevLang = i > 0 ? classifiedTokens[i - 1].lang : null;
        const nextLang = classifiedTokens.slice(i + 1).find((t) => t.lang)?.lang || null;
        lang = prevLang || nextLang || "en";
        tok.lang = lang;
      }
      pushToken(lang, tok.text);
    }
  }

  const finalChunks = [];
  for (const seg of mergedSegments) {
    if (!SPOKEN_CONTENT_RE.test(seg.text)) continue;
    for (const chunk of splitIntoSizedChunks(seg.text, maxSegmentLength)) {
      if (SPOKEN_CONTENT_RE.test(chunk)) {
        finalChunks.push({ lang: seg.lang, text: chunk });
      }
    }
  }
  return finalChunks;
}

export class VoiceManager {
  constructor() {
    this.stt = new RecorderSTT();
    this.sttSupported = this.stt.isSupported;
    this.ttsSupported = typeof Audio !== "undefined" && typeof fetch === "function";

    this.isSpeaking = false;
    this.activeSpeakToken = 0;
    this._currentAudio = null;
    this._currentAudioUrl = null;
    this._resolveCurrentAudio = null;
    this._fetchController = null;
    this._ttsQueue = [];
  }

  get isListening() {
    return this.stt.isListening;
  }

  getCapabilitySummary(ttsReady = true, sttReady = true) {
    if (this.sttSupported && sttReady && this.ttsSupported && ttsReady) {
      return { label: "Gemini STT + Edge TTS", ok: true };
    }
    if (this.ttsSupported && ttsReady) {
      return { label: "Edge TTS Ready", ok: true };
    }
    if (this.sttSupported) {
      return { label: "Mic Ready", ok: true };
    }
    return { label: "Unsupported", ok: false };
  }

  getRecognitionLocale(languagePreference) {
    if (languagePreference === "ta") {
      return "ta-IN";
    }
    return "en-IN";
  }

  async startListening({
    languagePreference = "auto",
    onStart,
    onTranscribing,
    onFinal,
    onEnd,
    onError,
  }) {
    if (!this.sttSupported) {
      onError?.(
        "Microphone recording is not supported in this browser. Try Chrome or Edge.",
        "unsupported"
      );
      return false;
    }

    // Never record while the assistant is speaking or already recording.
    if (this.isListening || this.isSpeaking) {
      console.debug("[VoiceManager STT] Skipping startListening (busy)", {
        isListening: this.isListening,
        isSpeaking: this.isSpeaking,
      });
      return false;
    }

    return this.stt.start({
      languagePreference,
      onStart,
      onTranscribing,
      onFinal,
      onEnd,
      onError,
    });
  }

  stopListening() {
    this.stt.stop();
  }

  abortListening() {
    this.stt.abort();
  }

  _cleanupCurrentAudio() {
    if (this._resolveCurrentAudio) {
      const resolvePending = this._resolveCurrentAudio;
      this._resolveCurrentAudio = null;
      resolvePending();
    }
    if (this._currentAudio) {
      try {
        this._currentAudio.pause();
        this._currentAudio.removeAttribute("src");
        this._currentAudio.load();
      } catch {
        // Ignore audio cleanup errors.
      }
      this._currentAudio = null;
    }
    if (this._currentAudioUrl) {
      try {
        URL.revokeObjectURL(this._currentAudioUrl);
      } catch {
        // Ignore URL cleanup errors.
      }
      this._currentAudioUrl = null;
    }
  }

  stopSpeaking() {
    this.activeSpeakToken += 1;
    this.isSpeaking = false;
    this._ttsQueue = [];
    if (this._fetchController) {
      this._fetchController.abort();
      this._fetchController = null;
    }
    this._cleanupCurrentAudio();
  }

  _playAudioBlob(blob, token, segmentLang, onActualStart) {
    return new Promise((resolve, reject) => {
      if (token !== this.activeSpeakToken) {
        resolve(false);
        return;
      }

      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      this._currentAudio = audio;
      this._currentAudioUrl = objectUrl;

      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        this._resolveCurrentAudio = null;
        this._cleanupCurrentAudio();
        fn(arg);
      };

      this._resolveCurrentAudio = () => finish(resolve, false);

      audio.addEventListener("play", () => {
        if (token === this.activeSpeakToken) {
          onActualStart?.(segmentLang);
        }
      });

      audio.addEventListener("ended", () => {
        finish(resolve, true);
      });

      audio.addEventListener("error", () => {
        finish(reject, new Error("Audio playback failed in the browser."));
      });

      audio.play().catch((err) => {
        finish(
          reject,
          err instanceof Error
            ? err
            : new Error("Browser blocked or failed audio playback.")
        );
      });
    });
  }

  async speak(text, { languageHint = "auto", rate = 1.0, onStart, onEnd, onError } = {}) {
    if (!this.ttsSupported) {
      onError?.("Audio playback is not supported in this browser.");
      return;
    }

    const sentences = splitSentencesForTTS(text, languageHint);
    if (!sentences.length) {
      this.isSpeaking = false;
      onEnd?.();
      return;
    }

    // Never leave the microphone recording while the assistant speaks.
    if (this.isListening) {
      this.abortListening();
    }

    this.stopSpeaking();
    this.isSpeaking = true;
    this._ttsQueue = [...sentences];
    const token = this.activeSpeakToken;
    const controller = new AbortController();
    this._fetchController = controller;

    let hasStartedAudio = false;
    const notifyActualStart = (segLang) => {
      if (!hasStartedAudio && token === this.activeSpeakToken) {
        hasStartedAudio = true;
        onStart?.(segLang);
      }
    };

    const t0 = performance.now();
    console.debug("[VoiceManager Edge TTS] Queueing sentences", {
      languageHint,
      rate,
      count: this._ttsQueue.length,
    });

    const fetchSentence = (sent) =>
      fetchTtsAudio({
        text: sent.text,
        language: sent.lang,
        speakingRate: rate,
        signal: controller.signal,
      }).catch((err) => {
        if (err?.name === "AbortError" || controller.signal.aborted) {
          return null;
        }
        throw err;
      });

    try {
      const firstSentence = this._ttsQueue.shift();
      let nextBlobPromise = fetchSentence(firstSentence);
      let currentSentence = firstSentence;

      while (currentSentence) {
        if (token !== this.activeSpeakToken) {
          return;
        }

        const currentBlob = await nextBlobPromise;
        if (!currentBlob || token !== this.activeSpeakToken) {
          return;
        }

        if (!hasStartedAudio) {
          console.info("[VoiceManager Edge TTS] First sentence ready", {
            ms: Math.round(performance.now() - t0),
            lang: currentSentence.lang,
          });
        }

        // Queue next sentence synthesis while current sentence plays.
        const upcomingSentence = this._ttsQueue.shift() || null;
        nextBlobPromise = upcomingSentence ? fetchSentence(upcomingSentence) : null;

        const completed = await this._playAudioBlob(
          currentBlob,
          token,
          currentSentence.lang,
          notifyActualStart
        );
        if (!completed || token !== this.activeSpeakToken) {
          return;
        }

        currentSentence = upcomingSentence;
      }

      if (token === this.activeSpeakToken) {
        this.isSpeaking = false;
        this._ttsQueue = [];
        this._fetchController = null;
        onEnd?.();
      }
    } catch (error) {
      if (token !== this.activeSpeakToken || error?.name === "AbortError") {
        return;
      }
      console.warn("[VoiceManager Edge TTS] Playback error:", error);
      this.isSpeaking = false;
      this._ttsQueue = [];
      this._fetchController = null;
      this._cleanupCurrentAudio();
      onError?.(error?.message || "Unable to play speech audio.");
    }
  }
}
