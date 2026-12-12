/**
 * Backend API client for the Ascent AI Virtual Assistant.
 * All Gemini API keys remain strictly on the Python FastAPI backend.
 */

const API_BASE =
  window.ASCENT_API_BASE ||
  (window.location.protocol === "file:" ||
  (window.location.port && window.location.port !== "8000")
    ? "http://127.0.0.1:8000"
    : "");

function isTransientStatus(status) {
  return status === 502 || status === 503 || status === 504 || status === 408;
}

async function fetchWithSingleRetry(url, options = {}) {
  try {
    const response = await fetch(url, options);
    if (isTransientStatus(response.status) && !options.signal?.aborted) {
      await new Promise((r) => setTimeout(r, 350));
      return fetch(url, options);
    }
    return response;
  } catch (err) {
    if (err?.name === "AbortError" || options.signal?.aborted) {
      throw err;
    }
    await new Promise((r) => setTimeout(r, 350));
    return fetch(url, options);
  }
}

async function requestJson(path, options = {}) {
  const response = await fetchWithSingleRetry(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data?.detail || `Request failed with status ${response.status}`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return data;
}

export function fetchHealth() {
  return requestJson("/api/health");
}

export function fetchCourses() {
  return requestJson("/api/courses");
}

export function sendChatMessage({ message, language, history, voiceMode = false }) {
  return requestJson("/api/chat", {
    method: "POST",
    body: JSON.stringify({
      message,
      language,
      history,
      voice_mode: Boolean(voiceMode),
    }),
  });
}

export async function fetchTtsAudio({ text, language, speakingRate = 1.0, signal }) {
  const response = await fetchWithSingleRetry(`${API_BASE}/api/tts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text,
      language,
      speaking_rate: speakingRate,
    }),
    signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail = data?.detail || `TTS request failed with status ${response.status}`;
    throw new Error(detail);
  }

  return response.blob();
}

export async function transcribeAudio({ audioBlob, language = "auto", signal }) {
  const ext =
    audioBlob?.type && audioBlob.type.includes("ogg")
      ? "ogg"
      : audioBlob?.type && audioBlob.type.includes("mp4")
        ? "mp4"
        : "webm";

  const buildBody = () => {
    const formData = new FormData();
    formData.append("audio", audioBlob, `utterance.${ext}`);
    formData.append("language", language);
    return formData;
  };

  let response;
  try {
    response = await fetch(`${API_BASE}/api/stt`, {
      method: "POST",
      body: buildBody(),
      signal,
    });
    if (isTransientStatus(response.status) && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, 350));
      response = await fetch(`${API_BASE}/api/stt`, {
        method: "POST",
        body: buildBody(),
        signal,
      });
    }
  } catch (err) {
    if (err?.name === "AbortError" || signal?.aborted) {
      throw err;
    }
    await new Promise((r) => setTimeout(r, 350));
    response = await fetch(`${API_BASE}/api/stt`, {
      method: "POST",
      body: buildBody(),
      signal,
    });
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data?.detail || `Transcription failed with status ${response.status}`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return data;
}
