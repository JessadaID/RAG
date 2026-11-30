# Thai RAG System v2 (OpenThai 2.1 OCR Text + pgvector + Redis + Groq)

Modern Retrieval-Augmented Generation (RAG) workspace engineered for Thai & English PDF documents with distributed HTTP-friendly service boundaries.

## Architecture & Stack

- **PDF Reader (OCR):** OpenThai 2.1 OCR Text (`iapp/OpenThai2.1-OCR-Text-20261118` via `ocr_service/` CPU FastAPI microservice, OpenVINO/ONNX Runtime, OpenAI-compatible `/v1/chat/completions` + `/ocr`)
- **Dense Embedding:** `BAAI/bge-m3` (1024-dim) via Ollama (`bge-m3:latest`)
- **Vector DB & Relational DB:** PostgreSQL 17 + `pgvector` (HNSW Cosine) + `pg_trgm` + Thai FTS (`pythainlp` `newmm`) + Weighted RRF
- **Cache & Queue:** Redis 7 (ARQ async ingestion queue + toggleable multi-layer cache via `CACHE_ENABLED`)
- **Storage:** Local Disk (`./storage/{collection_id}/{document_id}/`)
- **LLM:** Groq Cloud API (models configured via `.env`)
- **Backend:** FastAPI + SQLAlchemy 2.0 Async + Alembic (`uv`)
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4 + KaTeX + sanitized HTML table rendering

## Quick Start

### 1. Configure `.env`
Copy `.env.example` to `.env` (or verify existing `.env`) and set `GROQ_API_KEY` and endpoints:
```dotenv
GROQ_API_KEY=your_key
GROQ_MODEL=openai/gpt-oss-120b
GROQ_AVAILABLE_MODELS=openai/gpt-oss-120b,openai/gpt-oss-20b
OCR_API_BASE_URL=http://localhost:8001/v1
OCR_MODEL=openthai2.1-ocr-text
CACHE_ENABLED=true
```

### 2. Ensure Ollama has `bge-m3:latest` (and optional `sileader/qwen3guard:0.6b` for Prompt Guard)
```bash
ollama pull bge-m3:latest
ollama pull sileader/qwen3guard:0.6b
```

### 3. Start PostgreSQL, Redis, OpenThai 2.1 OCR Text & Slim Local ONNX Reranker (Docker Compose)
```bash
docker compose up -d --build
```
*(Both `openthai-ocr` and `reranker` run in lightweight `python:3.12-slim` CPU containers using ONNX Runtime with zero PyTorch overhead, keeping GPU VRAM free for Ollama `bge-m3:latest` and `sileader/qwen3guard:0.6b`.)*
*(The `openthai-ocr` container runs on CPU using `python:3.12-slim` and automatically downloads the ~6.6 MB `iapp/OpenThai2.1-OCR-Text-20261118` weights on first boot.)*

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

## Running OCR Standalone on a Company Server
Copy `ocr_service/` to your server and run:
```bash
cd ocr_service
pip install -r requirements.txt
PORT=8001 OCR_API_KEY=your-secret bash start.sh
```
Then set `OCR_API_BASE_URL=http://<SERVER_IP>:8001/v1` and `OCR_API_KEY=your-secret` in your local `.env`.

## Verification Commands
```bash
# Backend lint & unit tests
cd backend && uv run ruff check app tests ../ocr_service/server.py && uv run pytest -v

# Frontend lint & production build
cd frontend && npm run lint && npm run build
```
