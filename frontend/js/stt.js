/**
 * MediaRecorder + adaptive background-noise silence detection STT client.
 * - Calibrates volume threshold to ambient noise floor (prevents clipping first/last words).
 * - Stops after ~1.2s of post-speech silence or immediately on mic click.
 * - Sends complete utterance audio to POST /api/stt with selected language.
 */

import { transcribeAudio } from "./api.js";

const SILENCE_DURATION_MS = 1200;
const NOISE_CALIBRATION_MS = 320;
const NO_SPEECH_TIMEOUT_MS = 7500;
const MAX_RECORDING_MS = 45000;
const MIN_AUDIO_BYTES = 400;

function pickSupportedMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

export class RecorderSTT {
  constructor() {
    const nav = typeof navigator !== "undefined" ? navigator : null;
    this.isSupported = Boolean(
      nav?.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined"
    );

    this.isListening = false;
    this._mediaRecorder = null;
    this._stream = null;
    this._audioContext = null;
    this._monitorTimer = null;
    this._maxTimer = null;
    this._sttController = null;
    this._aborted = false;
    this._stoppedByUser = false;
    this._hasDetectedSpeech = false;
  }

  _cleanupMedia() {
    if (this._monitorTimer !== null) {
      clearInterval(this._monitorTimer);
      this._monitorTimer = null;
    }
    if (this._maxTimer !== null) {
      clearTimeout(this._maxTimer);
      this._maxTimer = null;
    }
    if (this._audioContext) {
      try {
        this._audioContext.close();
      } catch {
        // Ignore AudioContext close errors.
      }
      this._audioContext = null;
    }
    if (this._stream) {
      try {
        this._stream.getTracks().forEach((track) => track.stop());
      } catch {
        // Ignore track stop errors.
      }
      this._stream = null;
    }
    this._mediaRecorder = null;
  }

  async _startSilenceMonitor(stream, onSilenceStop, onNoSpeech) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext || null;
    if (!AudioCtx) {
      return;
    }

    try {
      const audioContext = new AudioCtx();
      if (audioContext.state === "suspended") {
        await audioContext.resume().catch(() => {});
      }
      this._audioContext = audioContext;

      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      const dataArray = new Float32Array(analyser.fftSize);
      const startedAt = Date.now();
      let lastVoiceAt = startedAt;
      let calibrationSamples = [];
      let noiseFloor = 0.008;
      let calibrated = false;

      this._monitorTimer = setInterval(() => {
        if (this._aborted || !this.isListening) return;

        analyser.getFloatTimeDomainData(dataArray);
        let sumSquares = 0;
        for (let i = 0; i < dataArray.length; i += 1) {
          sumSquares += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sumSquares / dataArray.length);
        const now = Date.now();
        const elapsed = now - startedAt;

        // Calibrate to ambient room noise during the first ~320ms,
        // but still detect immediate loud speech so the first word is never lost.
        if (!calibrated) {
          calibrationSamples.push(rms);
          if (elapsed >= NOISE_CALIBRATION_MS) {
            calibrationSamples.sort((a, b) => a - b);
            const median =
              calibrationSamples[Math.floor(calibrationSamples.length / 2)] || 0.006;
            noiseFloor = Math.min(0.04, Math.max(0.003, median));
            calibrated = true;
            console.debug("[RecorderSTT] Calibrated noise floor:", {
              noiseFloor: Number(noiseFloor.toFixed(4)),
            });
          } else if (rms >= 0.025) {
            this._hasDetectedSpeech = true;
            lastVoiceAt = now;
          }
          return;
        }

        const startThreshold = Math.max(0.011, noiseFloor * 2.5);
        const continueThreshold = Math.max(0.007, noiseFloor * 1.65);

        if (
          (!this._hasDetectedSpeech && rms >= startThreshold) ||
          (this._hasDetectedSpeech && rms >= continueThreshold)
        ) {
          this._hasDetectedSpeech = true;
          lastVoiceAt = now;
          return;
        }

        // Adapt noise floor smoothly during non-speech intervals.
        if (!this._hasDetectedSpeech && rms < startThreshold) {
          noiseFloor = Math.min(0.04, Math.max(0.003, noiseFloor * 0.9 + rms * 0.1));
        }

        if (this._hasDetectedSpeech && now - lastVoiceAt >= SILENCE_DURATION_MS) {
          console.debug("[RecorderSTT] ~1.2s silence reached; stopping recording");
          onSilenceStop();
        } else if (!this._hasDetectedSpeech && elapsed >= NO_SPEECH_TIMEOUT_MS) {
          console.debug("[RecorderSTT] No speech detected within timeout");
          onNoSpeech();
        }
      }, 80);
    } catch (err) {
      console.debug("[RecorderSTT] AudioContext silence monitor unavailable:", err);
    }
  }

  async start({
    languagePreference = "auto",
    onStart,
    onTranscribing,
    onFinal,
    onEnd,
    onError,
  }) {
    if (!this.isSupported) {
      onError?.(
        "Microphone recording is not supported in this browser. Try Chrome or Edge.",
        "unsupported"
      );
      return false;
    }

    if (this.isListening) {
      return false;
    }

    this._aborted = false;
    this._stoppedByUser = false;
    this._hasDetectedSpeech = false;

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        onError?.(
          "Microphone permission denied. Please allow microphone access in your browser.",
          "not-allowed"
        );
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        onError?.("No microphone was found on this device.", "audio-capture");
      } else {
        onError?.("Could not access microphone. Please check your device settings.", "audio-error");
      }
      return false;
    }

    if (this._aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }

    const mimeType = pickSupportedMimeType();
    let recorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      onError?.("Unable to initialize MediaRecorder in this browser.", "recorder-failed");
      return false;
    }

    this._stream = stream;
    this._mediaRecorder = recorder;
    this.isListening = true;

    const chunks = [];
    let noSpeechTriggered = false;

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      this.isListening = false;
      this._cleanupMedia();
      if (!this._aborted) {
        onError?.("Microphone recording encountered an error.", "recorder-error");
      }
    };

    recorder.onstop = async () => {
      const wasAborted = this._aborted;
      const wasUserStop = this._stoppedByUser;
      const recordedType = recorder.mimeType || mimeType || "audio/webm";

      this.isListening = false;
      this._cleanupMedia();

      if (wasAborted) {
        onEnd?.({ aborted: true, hadError: false, hasTranscript: false });
        return;
      }

      if (noSpeechTriggered && !wasUserStop) {
        onError?.(
          "No speech was detected. Click the microphone to try again.",
          "no-speech"
        );
        onEnd?.({ aborted: false, hadError: true, hasTranscript: false });
        return;
      }

      const audioBlob = new Blob(chunks, { type: recordedType });
      if (!chunks.length || audioBlob.size < MIN_AUDIO_BYTES) {
        onEnd?.({ aborted: false, hadError: false, hasTranscript: false });
        return;
      }

      const controller = new AbortController();
      this._sttController = controller;
      onTranscribing?.();

      const t0 = performance.now();
      try {
        const result = await transcribeAudio({
          audioBlob,
          language: languagePreference,
          signal: controller.signal,
        });

        if (this._aborted) {
          onEnd?.({ aborted: true, hadError: false, hasTranscript: false });
          return;
        }

        const transcript = (result?.transcript || "").trim();
        const detectedLang =
          result?.detected_language || (languagePreference === "ta" ? "ta" : "en");

        console.info("[RecorderSTT] Transcribed", {
          ms: Math.round(performance.now() - t0),
          bytes: audioBlob.size,
          detectedLang,
          transcript,
        });

        if (transcript) {
          onFinal?.(transcript, detectedLang);
        }
        onEnd?.({
          aborted: false,
          hadError: false,
          hasTranscript: Boolean(transcript),
        });
      } catch (err) {
        if (this._aborted || err?.name === "AbortError") {
          onEnd?.({ aborted: true, hadError: false, hasTranscript: false });
          return;
        }
        console.warn("[RecorderSTT] Transcription failed:", {
          ms: Math.round(performance.now() - t0),
          status: err?.status,
          message: err?.message,
        });
        onError?.(
          err?.message || "Speech transcription failed. Please try again.",
          err?.status === 429 ? "rate-limit" : "stt-error"
        );
        onEnd?.({ aborted: false, hadError: true, hasTranscript: false });
      } finally {
        if (this._sttController === controller) {
          this._sttController = null;
        }
      }
    };

    const requestStop = () => {
      if (recorder.state === "recording") {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors if recorder already stopped.
        }
      }
    };

    await this._startSilenceMonitor(
      stream,
      () => requestStop(),
      () => {
        noSpeechTriggered = true;
        requestStop();
      }
    );

    this._maxTimer = setTimeout(() => {
      console.debug("[RecorderSTT] Max utterance duration reached; committing recording");
      requestStop();
    }, MAX_RECORDING_MS);

    recorder.start(100);
    const uiLocale = languagePreference === "ta" ? "ta-IN" : "en-IN";
    console.debug("[RecorderSTT] Recording started", {
      languagePreference,
      mimeType: recorder.mimeType || mimeType || "default",
    });
    onStart?.(uiLocale);
    return true;
  }

  stop() {
    if (this._mediaRecorder && this._mediaRecorder.state === "recording") {
      this._stoppedByUser = true;
      try {
        this._mediaRecorder.stop();
      } catch {
        // Ignore stop errors.
      }
    }
  }

  abort() {
    this._aborted = true;
    if (this._sttController) {
      this._sttController.abort();
      this._sttController = null;
    }
    if (this._mediaRecorder && this._mediaRecorder.state === "recording") {
      try {
        this._mediaRecorder.stop();
      } catch {
        // Ignore stop errors.
      }
    } else {
      this._cleanupMedia();
    }
    this.isListening = false;
  }
}
