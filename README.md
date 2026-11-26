# Thai RAG System v2 (OpenThai 2.1 + pgvector + Redis + Groq)

Modern Retrieval-Augmented Generation (RAG) workspace engineered for Thai & English documents containing complex tables (`rowspan`/`colspan`), LaTeX math (`$$...$$`), and scanned layouts.

## Architecture & Stack

- **PDF Reader (OCR):** OpenThai 2.1 OCR Markdown (`iapp/OpenThai2.1-OCR-Markdown-20261118-GGUF` via `llama-server` CUDA)
- **Dense Embedding:** `BAAI/bge-m3` (1024-dim) via local Ollama (`bge-m3:latest`)
- **Vector DB & Relational DB:** PostgreSQL 17 + `pgvector` (HNSW Cosine) + `pg_trgm` + Thai FTS (`pythainlp` `newmm`) + Weighted RRF
- **Cache & Queue:** Redis 7 (ARQ async ingestion queue + toggleable multi-layer cache via `CACHE_ENABLED`)
- **Storage:** Local Disk (`./storage/{collection_id}/{document_id}/`)
- **LLM:** Groq Cloud API (models configured via `.env`)
- **Backend:** FastAPI + SQLAlchemy 2.0 Async + Alembic (`uv`)
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4 + KaTeX + sanitized HTML table rendering

## Quick Start

### 1. Configure `.env`
Copy `.env.example` to `.env` (or verify existing `.env`) and set `GROQ_API_KEY` and desired models:
```dotenv
GROQ_API_KEY=your_key
GROQ_MODEL=llama-3.3-70b-versatile
GROQ_REWRITE_MODEL=llama-3.1-8b-instant
GROQ_AVAILABLE_MODELS=llama-3.3-70b-versatile,qwen/qwen3-32b,llama-3.1-8b-instant
CACHE_ENABLED=true
```

### 2. Ensure Ollama has `bge-m3:latest`
```bash
ollama pull bge-m3:latest
```

### 3. Start PostgreSQL, Redis & OpenThai 2.1 OCR (Docker Compose)
```bash
# Start database & Redis
docker compose up -d postgres redis

# Build & start OpenThai 2.1 OCR GPU server (downloads ~1.1GB GGUF on first boot)
docker compose up -d --build openthai-ocr
```

### 4. Run Database Migrations
```bash
cd backend
uv sync --dev
uv run alembic upgrade head
```

### 5. Start ARQ Worker, FastAPI Backend & React Frontend
Run in 3 terminals:
```bash
# Terminal 1: ARQ Background Worker
cd backend && uv run arq app.workers.arq_worker.WorkerSettings

# Terminal 2: FastAPI Server
cd backend && uv run uvicorn app.main:app --reload --port 8000

# Terminal 3: React Frontend
cd frontend && npm install && npm run dev
```

Open `http://localhost:5173`.

## Verification Commands
```bash
# Backend lint & unit tests
cd backend && uv run ruff check app tests && uv run pytest -v

# Frontend lint & production build
cd frontend && npm run lint && npm run build
```
