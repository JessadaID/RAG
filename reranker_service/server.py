"""Lightweight CPU ONNX HTTP microservice for BAAI/bge-reranker-v2-m3."""

import asyncio
import hmac
import json
import math
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, status

DEFAULT_MODEL_DIR = "/models/bge-reranker-v2-m3"
DEFAULT_MODEL_NAME = "BAAI/bge-reranker-v2-m3"
DEFAULT_ONNX_FILE = "onnx/model_int8.onnx"
DEFAULT_THREADS = 4
DEFAULT_MAX_LENGTH = 512
DEFAULT_BATCH_SIZE = 16
LOGIT_CLIP_BOUND = 60.0
XLM_ROBERTA_DEFAULT_PAD_ID = 1


def get_reranker_config() -> tuple[Path, str, str, int, int, str]:
    """Read runtime reranker configuration from environment variables."""
    model_dir = Path(os.environ.get("RERANKER_MODEL_DIR", DEFAULT_MODEL_DIR)).resolve()
    model_name = os.environ.get("RERANKER_MODEL_NAME", DEFAULT_MODEL_NAME).strip()
    onnx_file = os.environ.get("RERANKER_ONNX_FILE", DEFAULT_ONNX_FILE).strip()
    threads = max(1, int(os.environ.get("RERANKER_THREADS", str(DEFAULT_THREADS))))
    max_length = max(32, int(os.environ.get("RERANKER_MAX_LENGTH", str(DEFAULT_MAX_LENGTH))))
    api_key = os.environ.get("RERANKER_API_KEY", "").strip()
    return (
        model_dir,
        model_name or DEFAULT_MODEL_NAME,
        onnx_file or DEFAULT_ONNX_FILE,
        threads,
        max_length,
        api_key,
    )


def verify_api_key(request: Request) -> None:
    """Verify optional RERANKER_API_KEY via Authorization Bearer or apikey header."""
    expected = getattr(request.app.state, "api_key", "")
    if not expected:
        return
    auth_header = request.headers.get("authorization", "")
    bearer_token = (
        auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    )
    api_key_header = request.headers.get("apikey", "").strip()
    provided = bearer_token or api_key_header
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing Reranker API key.",
        )


def sigmoid_scores(logits: list[float]) -> list[float]:
    """Convert raw cross-encoder logits into bounded (0, 1) relevance probabilities."""
    scores: list[float] = []
    for val in logits:
        clipped = max(-LOGIT_CLIP_BOUND, min(LOGIT_CLIP_BOUND, float(val)))
        scores.append(1.0 / (1.0 + math.exp(-clipped)))
    return scores


def _read_pad_token_id(model_dir: Path, tokenizer: Any) -> int:
    config_path = model_dir / "config.json"
    if config_path.is_file():
        cfg = json.loads(config_path.read_text(encoding="utf-8"))
        pad_id = cfg.get("pad_token_id")
        if isinstance(pad_id, int):
            return pad_id
    tok_pad = tokenizer.token_to_id("<pad>")
    return int(tok_pad) if isinstance(tok_pad, int) else XLM_ROBERTA_DEFAULT_PAD_ID


def _extract_1d_logits(raw_output: Any) -> list[float]:
    if raw_output.ndim == 2 and raw_output.shape[1] == 1:
        return [float(x) for x in raw_output[:, 0].tolist()]
    if raw_output.ndim == 2:
        return [float(x) for x in raw_output[:, -1].tolist()]
    return [float(x) for x in raw_output.reshape(-1).tolist()]


class OnnxCrossEncoderReranker:
    """CPU ONNX Runtime cross-encoder scorer using Rust `tokenizers` (zero PyTorch)."""

    def __init__(
        self,
        model_dir: Path,
        onnx_file: str,
        threads: int,
        max_length: int,
    ) -> None:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self._np = np
        tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        pad_id = _read_pad_token_id(model_dir, tokenizer)
        tokenizer.enable_padding(pad_id=pad_id, pad_token="<pad>")
        tokenizer.enable_truncation(max_length=max_length)
        self.tokenizer = tokenizer

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.session = ort.InferenceSession(
            str(model_dir / onnx_file),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self._input_names = {inp.name for inp in self.session.get_inputs()}

    def score_pairs(self, query: str, documents: list[str]) -> list[float]:
        """Compute relevance scores in [0, 1] for each (query, document) pair."""
        if not documents:
            return []

        np = self._np
        all_scores: list[float] = []
        for start in range(0, len(documents), DEFAULT_BATCH_SIZE):
            batch = documents[start : start + DEFAULT_BATCH_SIZE]
            encodings = self.tokenizer.encode_batch([(query, doc) for doc in batch])
            feed: dict[str, Any] = {
                "input_ids": np.asarray([e.ids for e in encodings], dtype=np.int64),
                "attention_mask": np.asarray([e.attention_mask for e in encodings], dtype=np.int64),
            }
            if "token_type_ids" in self._input_names:
                feed["token_type_ids"] = np.asarray(
                    [e.type_ids for e in encodings], dtype=np.int64
                )
            raw_logits = self.session.run(None, feed)[0]
            all_scores.extend(sigmoid_scores(_extract_1d_logits(raw_logits)))
        return all_scores


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Load ONNX cross-encoder engine once on startup."""
    model_dir, model_name, onnx_file, threads, max_length, api_key = get_reranker_config()
    app.state.model_dir = model_dir
    app.state.model_name = model_name
    app.state.onnx_file = onnx_file
    app.state.threads = threads
    app.state.max_length = max_length
    app.state.api_key = api_key
    if getattr(app.state, "reranker_engine", None) is None:
        app.state.reranker_engine = OnnxCrossEncoderReranker(
            model_dir=model_dir,
            onnx_file=onnx_file,
            threads=threads,
            max_length=max_length,
        )
    yield


app = FastAPI(
    title="Local ONNX Reranker HTTP Service",
    version="1.0.0",
    lifespan=lifespan,
)


@app.get("/health")
async def health(request: Request) -> dict[str, Any]:
    """Liveness and model configuration endpoint."""
    return {
        "status": "healthy",
        "model": getattr(request.app.state, "model_name", DEFAULT_MODEL_NAME),
        "onnx_file": getattr(request.app.state, "onnx_file", DEFAULT_ONNX_FILE),
        "threads": getattr(request.app.state, "threads", DEFAULT_THREADS),
        "max_length": getattr(request.app.state, "max_length", DEFAULT_MAX_LENGTH),
    }


def _parse_rerank_payload(body: Any) -> tuple[str, list[str], int | None]:
    if not isinstance(body, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Request body must be a JSON object.",
        )
    query = body.get("query")
    docs = body.get("documents") if "documents" in body else body.get("texts")
    if not isinstance(query, str) or not isinstance(docs, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Request must include 'query' (str) and 'documents' (list[str]).",
        )
    top_n = body.get("top_n")
    if top_n is not None and (not isinstance(top_n, int) or top_n <= 0):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="'top_n' must be a positive integer when provided.",
        )
    return query, [str(doc) for doc in docs], top_n


@app.post("/rerank")
async def rerank(request: Request) -> dict[str, Any]:
    """Score and rank candidate documents for a search query."""
    verify_api_key(request)
    body = await request.json()
    query, documents, top_n = _parse_rerank_payload(body)

    model_name = getattr(request.app.state, "model_name", DEFAULT_MODEL_NAME)
    if not documents or not query.strip():
        return {"model": model_name, "results": []}

    engine = request.app.state.reranker_engine
    scores = await asyncio.to_thread(engine.score_pairs, query, documents)
    ranked = [
        {"index": idx, "relevance_score": round(float(score), 6)}
        for idx, score in enumerate(scores)
    ]
    ranked.sort(key=lambda item: item["relevance_score"], reverse=True)
    if top_n is not None:
        ranked = ranked[:top_n]
    return {"model": model_name, "results": ranked}
