import { fetchCourses, fetchHealth, sendChatMessage } from "./api.js";
import { VoiceManager, detectTextLanguage } from "./speech.js";

const state = {
  language: "auto",
  autoSpeak: true,
  speechRate: 1.0,
  isSending: false,
  handsFree: false,
  voiceSessionToken: 0,
  restartTimerId: null,
  history: [],
  activeSpeechButton: null,
  catalogData: null,
};

const elements = {
  sidebar: document.getElementById("sidebar"),
  sidebarBackdrop: document.getElementById("sidebarBackdrop"),
  openSidebarBtn: document.getElementById("openSidebarBtn"),
  closeSidebarBtn: document.getElementById("closeSidebarBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  langButtons: document.querySelectorAll(".lang-btn"),
  langHint: document.getElementById("langHint"),
  activeLangPill: document.getElementById("activeLangPill"),
  autoSpeakToggle: document.getElementById("autoSpeakToggle"),
  speechRateRange: document.getElementById("speechRateRange"),
  speechRateValue: document.getElementById("speechRateValue"),
  voiceSupportBadge: document.getElementById("voiceSupportBadge"),
  tamilVoiceStatus: document.getElementById("tamilVoiceStatus"),
  courseCountBadge: document.getElementById("courseCountBadge"),
  openCoursesBtn: document.getElementById("openCoursesBtn"),
  backendStatusCard: document.getElementById("backendStatusCard"),
  backendStatusText: document.getElementById("backendStatusText"),
  stopConversationBtn: document.getElementById("stopConversationBtn"),
  stopSpeakingBtn: document.getElementById("stopSpeakingBtn"),
  chatMessages: document.getElementById("chatMessages"),
  welcomeCard: document.getElementById("welcomeCard"),
  voiceStage: document.getElementById("voiceStage"),
  voiceOrb: document.getElementById("voiceOrb"),
  voiceStageLabel: document.getElementById("voiceStageLabel"),
  voiceBanner: document.getElementById("voiceBanner"),
  voiceBannerText: document.getElementById("voiceBannerText"),
  cancelVoiceBtn: document.getElementById("cancelVoiceBtn"),
  noticeBanner: document.getElementById("noticeBanner"),
  noticeBannerText: document.getElementById("noticeBannerText"),
  dismissNoticeBtn: document.getElementById("dismissNoticeBtn"),
  chatForm: document.getElementById("chatForm"),
  messageInput: document.getElementById("messageInput"),
  micBtn: document.getElementById("micBtn"),
  sendBtn: document.getElementById("sendBtn"),
  coursesModal: document.getElementById("coursesModal"),
  closeCoursesBtn: document.getElementById("closeCoursesBtn"),
  coursesModalBody: document.getElementById("coursesModalBody"),
  modalTitle: document.getElementById("modalTitle"),
  modalSubtitle: document.querySelector("#coursesModal .modal-subtitle"),
};

const voiceManager = new VoiceManager();

const LANGUAGE_META = {
  auto: {
    pill: "Auto (EN / தமிழ்)",
    hint: "Auto-detects English, Tamil, or mixed speech in text and voice.",
  },
  en: {
    pill: "English",
    hint: "Assistant replies and transcribes in English (en-IN).",
  },
  ta: {
    pill: "தமிழ் (Tamil)",
    hint: "உதவியாளர் தமிழில் பதிலளிப்பார் மற்றும் பேசுவதை பதிவு செய்வார் (ta-IN).",
  },
};

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMessageText(rawText) {
  const escaped = escapeHtml(rawText);
  const lines = escaped.split(/\r?\n/);
  const blocks = [];
  let listItems = [];

  const applyInlineFormatting = (line) =>
    line
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const flushList = () => {
    if (listItems.length) {
      blocks.push(`<ul>${listItems.join("")}</ul>`);
      listItems = [];
    }
  };

  for (const line of lines) {
    const bulletMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (bulletMatch) {
      listItems.push(`<li>${applyInlineFormatting(bulletMatch[1])}</li>`);
    } else {
      flushList();
      if (line.trim()) {
        blocks.push(`<p>${applyInlineFormatting(line)}</p>`);
      }
    }
  }
  flushList();

  return blocks.join("") || `<p>${escaped}</p>`;
}

function showNotice(message) {
  elements.noticeBannerText.textContent = message;
  elements.noticeBanner.classList.remove("hidden");
}

function hideNotice() {
  elements.noticeBanner.classList.add("hidden");
  elements.noticeBannerText.textContent = "";
}

function setSidebarOpen(open) {
  elements.sidebar.classList.toggle("is-open", open);
  elements.sidebarBackdrop.classList.toggle("is-visible", open);
}

function updateLanguageUI(lang) {
  state.language = lang;
  elements.langButtons.forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.lang === lang);
  });
  const meta = LANGUAGE_META[lang] || LANGUAGE_META.auto;
  elements.langHint.textContent = meta.hint;
  elements.activeLangPill.textContent = meta.pill;
}

function resizeTextarea() {
  const input = elements.messageInput;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

function scrollToBottom() {
  elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
}

function formatTime() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function setSpeakingUI(isSpeaking, triggerBtn = null) {
  elements.stopSpeakingBtn.classList.toggle("hidden", !isSpeaking);
  if (state.activeSpeechButton && state.activeSpeechButton !== triggerBtn) {
    state.activeSpeechButton.classList.remove("is-speaking");
    state.activeSpeechButton.textContent = "Listen";
  }
  if (triggerBtn) {
    triggerBtn.classList.toggle("is-speaking", isSpeaking);
    triggerBtn.textContent = isSpeaking ? "Stop" : "Listen";
    state.activeSpeechButton = isSpeaking ? triggerBtn : null;
  } else if (!isSpeaking) {
    state.activeSpeechButton = null;
  }
}

function setVoiceStage(mode = "idle", lang = "en") {
  const stage = elements.voiceStage;
  const orb = elements.voiceOrb;
  const label = elements.voiceStageLabel;
  if (!stage || !orb || !label) return;

  stage.classList.remove("is-idle", "is-listening", "is-transcribing", "is-thinking", "is-speaking");

  if (mode === "listening") {
    stage.classList.add("is-listening");
    orb.setAttribute("aria-label", "Microphone listening");
    label.textContent = lang === "ta" ? "Listening... · கேட்கிறது..." : "Listening...";
    return;
  }

  if (mode === "transcribing") {
    stage.classList.add("is-idle", "is-transcribing");
    orb.setAttribute("aria-label", "Transcribing speech");
    label.textContent = lang === "ta" ? "Transcribing... · எழுத்தாக்குகிறது..." : "Transcribing...";
    return;
  }

  if (mode === "thinking") {
    stage.classList.add("is-idle", "is-thinking");
    orb.setAttribute("aria-label", "Assistant thinking");
    label.textContent = lang === "ta" ? "Thinking... · சிந்திக்கிறது..." : "Thinking...";
    return;
  }

  if (mode === "speaking") {
    stage.classList.add("is-speaking");
    orb.setAttribute("aria-label", "AI is speaking");
    label.textContent =
      lang === "ta" ? "Speaking... · பேசுகிறது..." : "Speaking...";
    return;
  }

  stage.classList.add("is-idle");
  orb.setAttribute("aria-label", "AI assistant idle");
  label.textContent = "";
}

function speakReply(text, langHint, buttonEl = null, onComplete = null) {
  voiceManager.speak(text, {
    languageHint: langHint,
    rate: state.speechRate,
    onStart: (activeSegLang) => {
      setSpeakingUI(true, buttonEl);
      const effectiveLang =
        langHint === "ta" || activeSegLang === "ta" ? "ta" : "en";
      setVoiceStage("speaking", effectiveLang);
    },
    onEnd: () => {
      setSpeakingUI(false, buttonEl);
      if (!voiceManager.isListening) {
        setVoiceStage("idle");
      }
      onComplete?.();
    },
    onWarning: (msg) => {
      showNotice(msg);
    },
    onError: (msg) => {
      setSpeakingUI(false, buttonEl);
      setVoiceStage("idle");
      showNotice(msg);
      onComplete?.();
    },
  });
}

function clearPendingRestart() {
  if (state.restartTimerId !== null) {
    clearTimeout(state.restartTimerId);
    state.restartTimerId = null;
  }
}

function updateHandsFreeUI(phase, detailText = "") {
  if (!state.handsFree || phase === "idle") {
    elements.micBtn.classList.remove("is-listening", "is-handsfree");
    elements.micBtn.setAttribute("aria-pressed", "false");
    elements.micBtn.setAttribute("aria-label", "Start hands-free voice conversation");
    elements.micBtn.title = "Start hands-free voice conversation (English or Tamil)";
    elements.stopConversationBtn.classList.add("hidden");
    elements.voiceBanner.classList.add("hidden");
    elements.voiceBanner.classList.remove("is-busy");
    if (!voiceManager.isListening && !voiceManager.isSpeaking) {
      setVoiceStage("idle");
    }
    return;
  }

  if (phase === "transcribing") {
    setVoiceStage("transcribing", state.language);
  } else if (phase === "processing") {
    setVoiceStage("thinking", state.language);
  }

  elements.micBtn.classList.add("is-handsfree");
  elements.micBtn.classList.toggle("is-listening", phase === "listening");
  elements.micBtn.setAttribute("aria-pressed", "true");
  elements.micBtn.setAttribute("aria-label", "Stop hands-free voice conversation");
  elements.micBtn.title = "Hands-free voice mode active (click to stop)";
  elements.stopConversationBtn.classList.remove("hidden");
  elements.voiceBanner.classList.remove("hidden");
  elements.voiceBanner.classList.toggle("is-busy", phase !== "listening");
  elements.voiceBannerText.textContent = detailText;
}

function stopHandsFreeConversation() {
  state.handsFree = false;
  state.voiceSessionToken += 1;
  clearPendingRestart();
  voiceManager.abortListening();
  voiceManager.stopSpeaking();
  setSpeakingUI(false);
  setVoiceStage("idle");
  updateHandsFreeUI("idle");
}

function scheduleHandsFreeRestart(sessionToken, delayMs = 300) {
  clearPendingRestart();
  if (!state.handsFree || sessionToken !== state.voiceSessionToken) {
    return;
  }
  state.restartTimerId = setTimeout(() => {
    state.restartTimerId = null;
    if (!state.handsFree || sessionToken !== state.voiceSessionToken) {
      return;
    }
    if (state.isSending || voiceManager.isSpeaking || voiceManager.isListening) {
      return;
    }
    beginVoiceTurn();
  }, delayMs);
}

let consecutiveEmptyVoiceTurns = 0;

function beginVoiceTurn() {
  if (
    !state.handsFree ||
    state.isSending ||
    voiceManager.isSpeaking ||
    voiceManager.isListening
  ) {
    return;
  }

  const sessionToken = state.voiceSessionToken;
  voiceManager.startListening({
    languagePreference: state.language,
    onStart: (locale) => {
      if (!state.handsFree || sessionToken !== state.voiceSessionToken) {
        voiceManager.abortListening();
        setVoiceStage("idle");
        return;
      }
      setVoiceStage("listening", locale === "ta-IN" ? "ta" : "en");
      const message =
        locale === "ta-IN"
          ? "Hands-Free Voice Mode · தமிழில் பதிவு செய்கிறது (click mic to send)"
          : "Hands-Free Voice Mode · Recording speech (click mic to send)";
      updateHandsFreeUI("listening", message);
    },
    onTranscribing: () => {
      if (!state.handsFree || sessionToken !== state.voiceSessionToken) {
        return;
      }
      updateHandsFreeUI("transcribing", "Hands-Free Voice Mode · Transcribing…");
    },
    onFinal: (finalText, sttDetectedLang) => {
      if (!state.handsFree || sessionToken !== state.voiceSessionToken) {
        return;
      }
      const cleaned = finalText.trim();
      if (!cleaned) {
        return;
      }
      consecutiveEmptyVoiceTurns = 0;
      // Show complete recognized transcript in the chat input before sending.
      elements.messageInput.value = cleaned;
      resizeTextarea();

      const detectedLang =
        state.language === "auto"
          ? sttDetectedLang || detectTextLanguage(cleaned)
          : state.language;
      updateHandsFreeUI("processing", "Hands-Free Voice Mode · Thinking…");
      handleSendMessage(cleaned, {
        fromVoice: true,
        detectedTranscriptLang: detectedLang,
        voiceSessionToken: sessionToken,
      });
    },
    onEnd: ({ aborted, hadError, hasTranscript }) => {
      if (!voiceManager.isSpeaking) {
        setVoiceStage("idle");
      }
      if (
        !state.handsFree ||
        sessionToken !== state.voiceSessionToken ||
        aborted ||
        hadError
      ) {
        return;
      }
      if (!hasTranscript && !state.isSending && !voiceManager.isSpeaking) {
        consecutiveEmptyVoiceTurns += 1;
        if (consecutiveEmptyVoiceTurns <= 2) {
          scheduleHandsFreeRestart(sessionToken, 350);
          return;
        }
        consecutiveEmptyVoiceTurns = 0;
        stopHandsFreeConversation();
        showNotice("No speech was captured. Click the microphone to resume.");
      }
    },
    onError: (msg) => {
      if (sessionToken !== state.voiceSessionToken) {
        return;
      }
      consecutiveEmptyVoiceTurns = 0;
      stopHandsFreeConversation();
      showNotice(msg);
    },
  });
}

function startHandsFreeConversation() {
  if (!voiceManager.sttSupported) {
    showNotice("Voice input is not supported in this browser. Try Chrome or Edge.");
    return;
  }
  if (state.handsFree) {
    return;
  }

  hideNotice();
  clearPendingRestart();
  voiceManager.stopSpeaking();
  setSpeakingUI(false);

  consecutiveEmptyVoiceTurns = 0;
  state.handsFree = true;
  state.voiceSessionToken += 1;

  if (state.isSending) {
    updateHandsFreeUI("processing", "Hands-Free Voice Mode · Waiting for current reply…");
    return;
  }

  beginVoiceTurn();
}

const ASSISTANT_LOGO_SRC = "/assets/ascent-ai-logo.jpg";

function createAssistantAvatar() {
  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";

  const img = document.createElement("img");
  img.src = ASSISTANT_LOGO_SRC;
  img.alt = "Ascent AI Technologies";
  img.className = "msg-avatar-img";
  avatar.appendChild(img);
  return avatar;
}

function appendMessage({ role, text, detectedLanguage = "en" }) {
  if (elements.welcomeCard) {
    elements.welcomeCard.classList.add("hidden");
  }

  const row = document.createElement("article");
  row.className = `message-row ${role === "user" ? "is-user" : "is-assistant"}`;

  let avatar;
  if (role === "user") {
    avatar = document.createElement("div");
    avatar.className = "msg-avatar";
    avatar.textContent = "You";
  } else {
    avatar = createAssistantAvatar();
  }

  const body = document.createElement("div");
  body.className = "msg-body";

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.innerHTML = formatMessageText(text);

  const meta = document.createElement("div");
  meta.className = "msg-meta";

  const timeSpan = document.createElement("span");
  timeSpan.textContent = formatTime();
  meta.appendChild(timeSpan);

  if (role === "assistant") {
    const langTag = document.createElement("span");
    langTag.textContent = detectedLanguage === "ta" ? "தமிழ்" : "EN";
    meta.appendChild(langTag);

    if (voiceManager.ttsSupported) {
      const listenBtn = document.createElement("button");
      listenBtn.type = "button";
      listenBtn.className = "msg-action-btn";
      listenBtn.textContent = "Listen";
      listenBtn.addEventListener("click", () => {
        if (listenBtn.classList.contains("is-speaking")) {
          voiceManager.stopSpeaking();
          setSpeakingUI(false, listenBtn);
          setVoiceStage("idle");
          if (state.handsFree && !state.isSending && !voiceManager.isListening) {
            scheduleHandsFreeRestart(state.voiceSessionToken, 200);
          }
        } else {
          const token = state.voiceSessionToken;
          if (state.handsFree) {
            clearPendingRestart();
            updateHandsFreeUI("speaking", "Hands-Free Voice Mode · Playing audio");
          }
          speakReply(text, detectedLanguage, listenBtn, () => {
            if (state.handsFree && token === state.voiceSessionToken && !state.isSending) {
              scheduleHandsFreeRestart(token, 200);
            }
          });
        }
      });
      meta.appendChild(listenBtn);
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-action-btn";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1400);
      } catch {
        showNotice("Could not copy text to clipboard.");
      }
    });
    meta.appendChild(copyBtn);
  }

  body.appendChild(bubble);
  body.appendChild(meta);
  row.appendChild(avatar);
  row.appendChild(body);
  elements.chatMessages.appendChild(row);
  scrollToBottom();
  return row;
}

function appendTypingIndicator() {
  const row = document.createElement("div");
  row.className = "message-row is-assistant";

  const body = document.createElement("div");
  body.className = "msg-body";
  body.innerHTML = `
    <div class="msg-bubble">
      <div class="typing-dots" aria-label="Assistant is typing">
        <span></span><span></span><span></span>
      </div>
    </div>
  `;

  row.appendChild(createAssistantAvatar());
  row.appendChild(body);
  elements.chatMessages.appendChild(row);
  scrollToBottom();
  return row;
}

async function handleSendMessage(rawMessage, options = {}) {
  const message = rawMessage.trim();
  if (!message || state.isSending) return;

  const {
    fromVoice = false,
    detectedTranscriptLang = null,
    voiceSessionToken = state.voiceSessionToken,
  } = options;

  hideNotice();
  clearPendingRestart();
  if (voiceManager.isListening) {
    voiceManager.abortListening();
  }
  voiceManager.stopSpeaking();
  setSpeakingUI(false);
  setVoiceStage("idle");

  state.isSending = true;
  elements.sendBtn.disabled = true;
  elements.messageInput.value = "";
  resizeTextarea();

  if (state.handsFree && voiceSessionToken === state.voiceSessionToken) {
    updateHandsFreeUI("processing", "Hands-Free Voice Mode · Thinking…");
  } else if (state.autoSpeak) {
    setVoiceStage("thinking", state.language);
  }

  appendMessage({ role: "user", text: message });
  const typingNode = appendTypingIndicator();

  const requestLanguage =
    state.language === "auto" && fromVoice && detectedTranscriptLang
      ? detectedTranscriptLang
      : state.language;

  try {
    const data = await sendChatMessage({
      message,
      language: requestLanguage,
      history: state.history,
      voiceMode: fromVoice || state.handsFree,
    });

    typingNode.remove();

    state.history.push({ role: "user", text: message });
    state.history.push({ role: "assistant", text: data.reply });
    if (state.history.length > 20) {
      state.history = state.history.slice(-20);
    }

    const replyLangHint =
      data.detected_language || detectedTranscriptLang || state.language;

    const msgRow = appendMessage({
      role: "assistant",
      text: data.reply,
      detectedLanguage: replyLangHint,
    });

    state.isSending = false;
    elements.sendBtn.disabled = false;

    const isSameHandsFreeSession =
      state.handsFree && voiceSessionToken === state.voiceSessionToken;

    if (state.autoSpeak && voiceManager.ttsSupported) {
      const listenBtn = msgRow.querySelector(".msg-action-btn");
      if (isSameHandsFreeSession) {
        updateHandsFreeUI("speaking", "Hands-Free Voice Mode · Speaking…");
      }
      speakReply(data.reply, replyLangHint, listenBtn, () => {
        if (state.handsFree && voiceSessionToken === state.voiceSessionToken) {
          scheduleHandsFreeRestart(voiceSessionToken);
        }
      });
    } else if (isSameHandsFreeSession) {
      setVoiceStage("idle");
      scheduleHandsFreeRestart(voiceSessionToken);
    } else {
      setVoiceStage("idle");
    }
  } catch (error) {
    typingNode.remove();
    setVoiceStage("idle");
    if (state.handsFree) {
      stopHandsFreeConversation();
    }
    showNotice(error.message || "Failed to reach the assistant backend.");
  } finally {
    state.isSending = false;
    elements.sendBtn.disabled = false;
    if (!state.handsFree) {
      elements.messageInput.focus();
    }
  }
}

function renderBulletList(items) {
  if (!Array.isArray(items) || !items.length) return "";
  return `<ul class="detail-list">${items
    .map((item) => `<li>${escapeHtml(String(item))}</li>`)
    .join("")}</ul>`;
}

function getSafeOfficialUrl(url) {
  return typeof url === "string" && url.startsWith("https://") ? url : "";
}

function renderCourseDetail(course, catalogData) {
  const container = elements.coursesModalBody;
  const courseName = course.name || course.title || "Course";
  const modules = Array.isArray(course.modules) ? course.modules : [];
  const totalSubtopics = modules.reduce(
    (sum, mod) => sum + (Array.isArray(mod.subtopics) ? mod.subtopics.length : 0),
    0
  );
  const sourceUrl = getSafeOfficialUrl(course.source_url);

  if (elements.modalTitle) {
    elements.modalTitle.textContent = courseName;
  }
  if (elements.modalSubtitle) {
    elements.modalSubtitle.textContent = `${
      course.category || "Ascent AI Course"
    } · ${modules.length} Modules · ${totalSubtopics} Subtopics`;
  }

  container.innerHTML = "";
  container.scrollTop = 0;

  const topbar = document.createElement("div");
  topbar.className = "detail-topbar";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "modal-back-btn";
  backBtn.textContent = "← Back to All Courses";
  backBtn.addEventListener("click", () => renderCourseModal(catalogData));
  topbar.appendChild(backBtn);

  if (sourceUrl) {
    const link = document.createElement("a");
    link.href = sourceUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "course-official-link";
    link.textContent = "Official Course Page →";
    topbar.appendChild(link);
  }
  container.appendChild(topbar);

  // Description & tags
  const descSection = document.createElement("div");
  descSection.className = "detail-section";
  const metaTags = [
    course.category,
    modules.length ? `${modules.length} Modules` : null,
    ...(Array.isArray(course.tags) ? course.tags : []),
  ]
    .filter(Boolean)
    .map((t) => `<span class="course-tag">${escapeHtml(String(t))}</span>`)
    .join("");
  descSection.innerHTML = `
    ${metaTags ? `<div class="course-meta">${metaTags}</div>` : ""}
    <h4>Course Description</h4>
    <p>${escapeHtml(course.description || course.short_description || "Not specified on the official website")}</p>
  `;
  container.appendChild(descSection);

  // Course Objectives
  if (Array.isArray(course.course_objectives) && course.course_objectives.length) {
    const objSection = document.createElement("div");
    objSection.className = "detail-section";
    objSection.innerHTML = `
      <h4>Course Objectives</h4>
      ${renderBulletList(course.course_objectives)}
    `;
    container.appendChild(objSection);
  }

  // Expandable Module-Wise Syllabus
  if (modules.length) {
    const syllabusSection = document.createElement("div");
    syllabusSection.className = "detail-section";

    const headerRow = document.createElement("div");
    headerRow.className = "syllabus-header";
    const heading = document.createElement("h4");
    heading.textContent = `Complete Module-Wise Syllabus (${modules.length} Modules)`;
    const toggleAllBtn = document.createElement("button");
    toggleAllBtn.type = "button";
    toggleAllBtn.className = "syllabus-toggle-btn";
    toggleAllBtn.textContent = "Expand All";

    headerRow.appendChild(heading);
    headerRow.appendChild(toggleAllBtn);
    syllabusSection.appendChild(headerRow);

    const moduleList = document.createElement("div");
    moduleList.className = "module-list";

    const accordions = [];
    modules.forEach((mod, idx) => {
      const details = document.createElement("details");
      details.className = "module-accordion";
      if (idx === 0) {
        details.open = true;
      }

      const subtopics = Array.isArray(mod.subtopics) ? mod.subtopics : [];
      const modNumber = mod.module_number ?? idx + 1;
      const modName = mod.module_name || `Module ${modNumber}`;

      details.innerHTML = `
        <summary class="module-summary">
          <span class="module-summary-left">
            <span class="module-chevron" aria-hidden="true">&#9654;</span>
            <span>Module ${escapeHtml(String(modNumber))}: ${escapeHtml(modName)}</span>
          </span>
          <span class="module-count-pill">${subtopics.length} topics</span>
        </summary>
        <div class="module-topics">
          ${
            subtopics.length
              ? renderBulletList(subtopics)
              : "<p>No subtopics listed.</p>"
          }
        </div>
      `;
      accordions.push(details);
      moduleList.appendChild(details);
    });

    toggleAllBtn.addEventListener("click", () => {
      const shouldExpand = accordions.some((el) => !el.open);
      accordions.forEach((el) => {
        el.open = shouldExpand;
      });
      toggleAllBtn.textContent = shouldExpand ? "Collapse All" : "Expand All";
    });

    syllabusSection.appendChild(moduleList);
    container.appendChild(syllabusSection);
  }

  // Skills Covered
  if (Array.isArray(course.skills_covered) && course.skills_covered.length) {
    const skillsSection = document.createElement("div");
    skillsSection.className = "detail-section";
    skillsSection.innerHTML = `
      <h4>Skills Covered</h4>
      <div class="course-meta" style="margin-bottom:0;">
        ${course.skills_covered
          .map((skill) => `<span class="course-tag">${escapeHtml(String(skill))}</span>`)
          .join("")}
      </div>
    `;
    container.appendChild(skillsSection);
  }

  // Learning Outcomes
  if (Array.isArray(course.learning_outcomes) && course.learning_outcomes.length) {
    const outcomesSection = document.createElement("div");
    outcomesSection.className = "detail-section";
    outcomesSection.innerHTML = `
      <h4>Learning Outcomes</h4>
      ${renderBulletList(course.learning_outcomes)}
    `;
    container.appendChild(outcomesSection);
  }

  // Eligibility, Prerequisites & Target Audience
  const metaSection = document.createElement("div");
  metaSection.className = "detail-section";
  const prereqHtml = Array.isArray(course.prerequisites)
    ? renderBulletList(course.prerequisites)
    : `<p>${escapeHtml(String(course.prerequisites || "Not specified on the official website"))}</p>`;
  const audienceHtml = Array.isArray(course.target_audience) && course.target_audience.length
    ? renderBulletList(course.target_audience)
    : `<p>Not specified on the official website</p>`;

  metaSection.innerHTML = `
    <h4>Eligibility, Prerequisites &amp; Target Audience</h4>
    <p style="margin-bottom:8px;"><strong>Eligibility:</strong> ${escapeHtml(
      String(course.eligibility || "Not specified on the official website")
    )}</p>
    <p style="margin-bottom:4px;"><strong>Prerequisites:</strong></p>
    ${prereqHtml}
    <p style="margin:8px 0 4px;"><strong>Target Audience:</strong></p>
    ${audienceHtml}
  `;
  container.appendChild(metaSection);
}

function renderCourseModal(data) {
  const { company, courses = [], faqs = [] } = data;
  const container = elements.coursesModalBody;
  container.innerHTML = "";
  container.scrollTop = 0;

  const totalModules = courses.reduce(
    (sum, c) => sum + (Array.isArray(c.modules) ? c.modules.length : 0),
    0
  );
  const totalSubtopics = courses.reduce(
    (sum, c) =>
      sum +
      (Array.isArray(c.modules)
        ? c.modules.reduce(
            (mSum, m) => mSum + (Array.isArray(m.subtopics) ? m.subtopics.length : 0),
            0
          )
        : 0),
    0
  );

  if (elements.modalTitle) {
    elements.modalTitle.textContent = "Ascent AI Technologies — Course Catalog";
  }
  if (elements.modalSubtitle) {
    elements.modalSubtitle.textContent = courses.length
      ? `${courses.length} Official Courses · ${totalModules} Modules · ${totalSubtopics} Subtopics`
      : "Loaded directly from verified backend course data";
  }

  const contactItems = ["tagline", "website", "phone", "location"]
    .filter((key) => company?.[key])
    .map((key) => `<strong>${escapeHtml(key)}:</strong> ${escapeHtml(String(company[key]))}`);

  if (contactItems.length) {
    const infoBox = document.createElement("div");
    infoBox.className = "course-card";
    infoBox.innerHTML = `
      <h3>${escapeHtml(company.name || "Ascent AI Technologies")}</h3>
      <p style="margin:0;font-size:0.86rem;line-height:1.6;">${contactItems.join(" · ")}</p>
    `;
    container.appendChild(infoBox);
  }

  if (!courses.length) {
    const empty = document.createElement("div");
    empty.className = "empty-catalog";
    empty.innerHTML = `
      <h3>No Official Courses Added Yet</h3>
      <p>
        Ascent AI Technologies course details have not been populated in
        <code>backend/data/courses.json</code> yet. To maintain strict accuracy, the
        assistant will not invent course names or schedules.
      </p>
    `;
    container.appendChild(empty);
  } else {
    for (const course of courses) {
      const card = document.createElement("div");
      card.className = "course-card";

      const courseName = course.name || course.title || "Course";
      const moduleCount = Array.isArray(course.modules) ? course.modules.length : 0;
      const tags = [
        course.category,
        moduleCount ? `${moduleCount} Modules` : null,
        ...(Array.isArray(course.tags) ? course.tags.slice(0, 3) : []),
      ]
        .filter(Boolean)
        .map((t) => `<span class="course-tag">${escapeHtml(String(t))}</span>`)
        .join("");

      const summary = course.short_description || course.description || "";
      const sourceUrl = getSafeOfficialUrl(course.source_url);

      card.innerHTML = `
        <h3>${escapeHtml(courseName)}</h3>
        ${tags ? `<div class="course-meta">${tags}</div>` : ""}
        ${summary ? `<p style="margin:0;font-size:0.88rem;line-height:1.55;">${escapeHtml(summary)}</p>` : ""}
      `;

      const actionsRow = document.createElement("div");
      actionsRow.className = "course-actions-row";

      const detailBtn = document.createElement("button");
      detailBtn.type = "button";
      detailBtn.className = "course-detail-btn";
      detailBtn.textContent = "View Syllabus & Details";
      detailBtn.addEventListener("click", () => renderCourseDetail(course, data));
      actionsRow.appendChild(detailBtn);

      if (sourceUrl) {
        const link = document.createElement("a");
        link.href = sourceUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.className = "course-official-link";
        link.textContent = "Official Course Page →";
        actionsRow.appendChild(link);
      }

      card.appendChild(actionsRow);
      container.appendChild(card);
    }
  }

  if (faqs.length) {
    const faqWrap = document.createElement("div");
    faqWrap.className = "course-card";
    faqWrap.innerHTML = `
      <h3>Frequently Asked Questions</h3>
      ${faqs
        .map(
          (f) =>
            `<p style="margin:8px 0 0;font-size:0.86rem;"><strong>${escapeHtml(
              f.question || ""
            )}</strong><br/>${escapeHtml(f.answer || "")}</p>`
        )
        .join("")}
    `;
    container.appendChild(faqWrap);
  }
}

async function syncCourseCatalogCount() {
  try {
    const data = await fetchCourses();
    state.catalogData = data;
    const count = Array.isArray(data?.courses) ? data.courses.length : 0;
    elements.courseCountBadge.textContent = String(count);
  } catch {
    // Keep health fallback if /api/courses is unreachable.
  }
}

async function openCoursesCatalog() {
  elements.coursesModal.classList.remove("hidden");
  elements.coursesModalBody.innerHTML = `<p style="margin:0;color:#64748b;">Loading official course catalog…</p>`;
  try {
    const data = await fetchCourses();
    state.catalogData = data;
    elements.courseCountBadge.textContent = String(
      Array.isArray(data?.courses) ? data.courses.length : 0
    );
    renderCourseModal(data);
  } catch (error) {
    elements.coursesModalBody.innerHTML = `<p style="margin:0;color:#b91c1c;">${escapeHtml(
      error.message || "Unable to load courses."
    )}</p>`;
  }
}

async function checkBackendHealth() {
  try {
    const health = await fetchHealth();
    if (!state.catalogData) {
      elements.courseCountBadge.textContent = String(health.course_count ?? 0);
    }

    const cap = voiceManager.getCapabilitySummary(
      Boolean(health.tts_configured),
      Boolean(health.stt_configured)
    );
    elements.voiceSupportBadge.textContent = cap.label;
    updateTamilVoiceStatus(health.tts_configured, health.stt_configured);

    if (health.gemini_configured) {
      elements.backendStatusCard.classList.add("is-ready");
      elements.backendStatusCard.classList.remove("is-error");
      elements.backendStatusText.textContent = `Backend ready (${health.model})`;
    } else {
      elements.backendStatusCard.classList.remove("is-ready");
      elements.backendStatusCard.classList.add("is-error");
      elements.backendStatusText.textContent = "Add GEMINI_API_KEY in backend/.env";
    }
  } catch {
    elements.backendStatusCard.classList.remove("is-ready");
    elements.backendStatusCard.classList.add("is-error");
    elements.backendStatusText.textContent = "Backend offline";
    updateTamilVoiceStatus(false, false);
  }
}

function resetConversation() {
  stopHandsFreeConversation();
  state.history = [];
  hideNotice();

  const rows = elements.chatMessages.querySelectorAll(".message-row");
  rows.forEach((row) => row.remove());
  if (elements.welcomeCard) {
    elements.welcomeCard.classList.remove("hidden");
  }
  setSidebarOpen(false);
}

function updateTamilVoiceStatus(ttsConfigured = null, sttConfigured = null) {
  if (!elements.tamilVoiceStatus) return;
  if (!voiceManager.ttsSupported) {
    elements.tamilVoiceStatus.textContent = "Audio playback is not supported in this browser.";
    return;
  }
  if (ttsConfigured === true && sttConfigured === true) {
    elements.tamilVoiceStatus.textContent =
      "Free Voice Ready: Gemini STT + Edge TTS (ta-IN & en-IN).";
  } else if (ttsConfigured === true && sttConfigured === false) {
    elements.tamilVoiceStatus.textContent =
      "Edge TTS ready (ta-IN & en-IN); add GEMINI_API_KEY in backend/.env for STT.";
  } else if (ttsConfigured === false) {
    elements.tamilVoiceStatus.textContent = "Voice backend offline.";
  } else {
    elements.tamilVoiceStatus.textContent = "Checking voice service status…";
  }
}

function initVoiceControls() {
  const cap = voiceManager.getCapabilitySummary();
  elements.voiceSupportBadge.textContent = cap.label;
  updateTamilVoiceStatus(null, null);

  if (!voiceManager.sttSupported) {
    elements.micBtn.disabled = true;
    elements.micBtn.title = "Voice input not supported in this browser";
  }

  elements.autoSpeakToggle.addEventListener("change", (event) => {
    state.autoSpeak = event.target.checked;
    if (!state.autoSpeak) {
      voiceManager.stopSpeaking();
      setSpeakingUI(false);
      if (!voiceManager.isListening) {
        setVoiceStage("idle");
      }
      if (state.handsFree && !state.isSending && !voiceManager.isListening) {
        scheduleHandsFreeRestart(state.voiceSessionToken, 200);
      }
    }
  });

  elements.speechRateRange.addEventListener("input", (event) => {
    state.speechRate = Number(event.target.value);
    elements.speechRateValue.textContent = `${state.speechRate.toFixed(2).replace(/\.00$/, ".0")}x`;
  });

  elements.stopSpeakingBtn.addEventListener("click", () => {
    voiceManager.stopSpeaking();
    setSpeakingUI(false);
    setVoiceStage("idle");
    if (state.handsFree && !state.isSending && !voiceManager.isListening) {
      scheduleHandsFreeRestart(state.voiceSessionToken, 200);
    }
  });

  elements.stopConversationBtn.addEventListener("click", stopHandsFreeConversation);

  elements.micBtn.addEventListener("click", () => {
    if (voiceManager.isListening) {
      voiceManager.stopListening();
    } else if (state.handsFree) {
      stopHandsFreeConversation();
    } else {
      startHandsFreeConversation();
    }
  });

  elements.cancelVoiceBtn.addEventListener("click", stopHandsFreeConversation);
}

function bindEvents() {
  elements.openSidebarBtn.addEventListener("click", () => setSidebarOpen(true));
  elements.closeSidebarBtn.addEventListener("click", () => setSidebarOpen(false));
  elements.sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));

  elements.newChatBtn.addEventListener("click", resetConversation);

  elements.langButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      updateLanguageUI(btn.dataset.lang);
      setSidebarOpen(false);
      if (state.handsFree && voiceManager.isListening) {
        voiceManager.abortListening();
        scheduleHandsFreeRestart(state.voiceSessionToken, 150);
      }
    });
  });

  elements.openCoursesBtn.addEventListener("click", () => {
    setSidebarOpen(false);
    openCoursesCatalog();
  });
  elements.closeCoursesBtn.addEventListener("click", () => {
    elements.coursesModal.classList.add("hidden");
  });
  elements.coursesModal.addEventListener("click", (event) => {
    if (event.target === elements.coursesModal) {
      elements.coursesModal.classList.add("hidden");
    }
  });

  elements.dismissNoticeBtn.addEventListener("click", hideNotice);

  document.querySelectorAll(".starter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const prompt = chip.dataset.prompt || "";
      handleSendMessage(prompt);
    });
  });

  elements.messageInput.addEventListener("input", resizeTextarea);
  elements.messageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSendMessage(elements.messageInput.value);
    }
  });

  elements.chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    handleSendMessage(elements.messageInput.value);
  });
}

function init() {
  updateLanguageUI("auto");
  setVoiceStage("idle");
  initVoiceControls();
  bindEvents();
  checkBackendHealth();
  syncCourseCatalogCount();
}

init();
