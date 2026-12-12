# Ascent AI Technologies — Bilingual Virtual Assistant

A responsive **English & Tamil (தமிழ்)** AI Virtual Assistant for **Ascent AI Technologies**, built with **HTML, CSS, JavaScript**, **Python FastAPI**, **Google Gemini (`google-genai`)**, **MediaRecorder + Gemini Speech-to-Text**, and **Microsoft Edge Neural TTS (`edge-tts`)**.

---

## Project Overview

This application acts as an interactive, voice-enabled course and training assistant for **Ascent AI Technologies** (`https://ascentaitech.com/`). It answers questions in both **English** and **Tamil** grounded strictly in the verified company course catalog (`backend/data/courses.json`), keeps all API keys securely on the backend, and provides hands-free voice conversation with real-time circular orb visual feedback.

---

## Features

- **Bilingual Conversations (Auto / English / Tamil)**: Responds naturally in English, Tamil, or Auto-detected user language.
- **Official Course Knowledge Base**: Structured catalog covering 16 courses, modules, subtopics, skills, objectives, learning outcomes, and FAQs with strict no-hallucination and no-fee-disclosure rules.
- **Interactive Course Catalog Modal**: Dynamic course count badge, searchable/viewable catalog, and expandable module-wise syllabus sections with official course page links.
- **Hands-Free & Push-to-Talk Voice Input**:
  - Uses browser `MediaRecorder` with `echoCancellation`, `noiseSuppression`, `autoGainControl`, and background-noise-calibrated silence detection.
  - Sends recorded audio to `/api/stt` powered by Google Gemini with course vocabulary spelling hints.
- **Natural Bilingual Text-to-Speech (Free)**:
  - Uses `edge-tts` (`ta-IN-PallaviNeural` for Tamil and `en-IN-NeerjaNeural` for English) via `/api/tts` returning MP3 audio.
  - Supports mixed Tamil + English segments, sentence-level queued playback for faster first-audio start, speed control, Listen/Repeat per message, and Stop Audio.
- **3-State Circular AI Orb Visualization**: Smooth CSS animations synced directly to live `Idle`, `Listening`, `Transcribing` / `Thinking`, and `AI Speaking` states.
- **Responsive Design & Secure Backend**: Works across desktop and mobile viewports; keeps `GEMINI_API_KEY` and configuration strictly server-side.

---

## Technologies Used

- **Frontend**: HTML5, CSS3, Vanilla JavaScript (ES Modules), Browser `MediaRecorder` & Web Audio API
- **Backend**: Python, FastAPI, Uvicorn, Pydantic, `python-dotenv`
- **AI & Speech**:
  - `google-genai` (Google Gemini API for bilingual chat and speech-to-text transcription)
  - `edge-tts` (Free neural Tamil & English speech synthesis)
  - `google-cloud-texttospeech` (optional legacy dependency retained in `backend/app/tts_service.py`)

---

## Project Folder Structure

```text
ascent-ai-assistant/
├── .gitignore
├── README.md
├── backend/
│   ├── .env.example              # Environment variable template (copy to backend/.env)
│   ├── requirements.txt          # Python dependencies
│   ├── data/
│   │   └── courses.json          # Verified Ascent AI Technologies course catalog
│   └── app/
│       ├── __init__.py
│       ├── config.py             # Backend settings loader (reads backend/.env)
│       ├── gemini_client.py      # Shared Gemini client, retry logic, and rate-limit handling
│       ├── gemini_service.py     # Bilingual chat generation with course KB grounding
│       ├── knowledge_base.py     # Loads and formats courses.json into prompt context
│       ├── main.py               # FastAPI server, API routes, and static frontend serving
│       ├── schemas.py            # Pydantic request/response schemas
│       ├── stt_service.py        # Gemini-based Tamil/English speech-to-text (/api/stt)
│       ├── tts_free.py           # Free edge-tts Tamil/English MP3 synthesis (/api/tts)
│       └── tts_service.py        # Optional Google Cloud TTS helper (unused by default)
└── frontend/
    ├── index.html                # Main assistant & course catalog modal UI
    ├── assets/
    │   └── ascent-ai-logo.jpg    # Ascent AI Technologies branding logo
    ├── css/
    │   └── styles.css            # Responsive styling & 3-state circular orb animations
    └── js/
        ├── api.js                # Backend REST API client (/api/health, /courses, /chat, /stt, /tts)
        ├── app.js                # Chat state, hands-free loop, orb state controller, catalog UI
        ├── speech.js             # TTS playback manager, sentence queue, speed & stop controls
        └── stt.js                # MediaRecorder + adaptive silence calibration for /api/stt
```

---

## Installation Instructions

1. **Clone the repository**
   ```bash
   git clone <your-repository-url>
   cd ascent-ai-assistant
   ```

2. **Create and activate a Python virtual environment** (recommended inside `backend/`):
   - **Windows (PowerShell)**:
     ```powershell
     cd backend
     python -m venv venv
     .\venv\Scripts\Activate.ps1
     ```
   - **macOS / Linux**:
     ```bash
     cd backend
     python3 -m venv venv
     source venv/bin/activate
     ```

3. **Install backend dependencies**
   ```bash
   pip install -r requirements.txt
   ```

---

## Environment Variable Configuration

Create `backend/.env` from `backend/.env.example` (never commit `backend/.env` to Git):

```powershell
Copy-Item backend\.env.example backend\.env
```

Edit `backend/.env` and configure your values:

| Variable | Description | Example / Default |
|---|---|---|
| `GEMINI_API_KEY` | **Required.** Your Google Gemini API key (backend only) | `your_google_gemini_api_key_here` |
| `GEMINI_MODEL` | Gemini model ID used for chat & STT | `gemini-3.5-flash-lite` (fallback: `gemini-2.5-flash`) |
| `APP_ENV` | Application environment | `development` |
| `CORS_ORIGINS` | Comma-separated allowed origins | `http://127.0.0.1:8000,http://localhost:8000` |
| `GOOGLE_APPLICATION_CREDENTIALS` | *(Optional)* Path to GCP credentials if using `tts_service.py` | *(leave blank for free `edge-tts`)* |
| `GOOGLE_TTS_VOICE_TA` / `GOOGLE_TTS_VOICE_EN` | *(Optional)* Custom Cloud TTS voice overrides | *(leave blank)* |

---

## How to Run Backend & Frontend

FastAPI serves both the REST API endpoints (`/api/*`) and the static frontend files (`frontend/`) from a single server:

1. **Start the FastAPI backend + frontend server**:
   From the `backend` folder (with `venv` activated):
   ```powershell
   .\venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
   ```

2. **Open the application**:
   Navigate to [http://127.0.0.1:8000](http://127.0.0.1:8000) in Google Chrome or Microsoft Edge and allow microphone access if you want to use voice input.

### API Endpoints
- `GET /api/health` — Health check & backend readiness status
- `GET /api/courses` — Verified Ascent AI Technologies company info, courses, and FAQs
- `POST /api/chat` — Bilingual AI chat endpoint grounded in `courses.json`
- `POST /api/stt` — Speech-to-Text transcription via Gemini
- `POST /api/tts` — Text-to-Speech MP3 synthesis via `edge-tts`
