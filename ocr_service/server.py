"""Lightweight CPU HTTP microservice wrapping iapp/OpenThai2.1-OCR-Text-20261118."""

import asyncio
import base64
import hmac
import importlib
import io
import os
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, File, HTTPException, Request, UploadFile, status
from PIL import Image

DEFAULT_MODEL_DIR = "/models/OpenThai2.1-OCR-Text"
DEFAULT_MODEL_NAME = "openthai2.1-ocr-text"
DEFAULT_THREADS = 2


def get_ocr_config() -> tuple[Path, str, int, str]:
    """Read runtime OCR configuration from environment variables."""
    model_dir = Path(os.environ.get("OCR_MODEL_DIR", DEFAULT_MODEL_DIR)).resolve()
    model_name = os.environ.get("OCR_MODEL_NAME", DEFAULT_MODEL_NAME).strip() or DEFAULT_MODEL_NAME
    threads = max(1, int(os.environ.get("OCR_THREADS", str(DEFAULT_THREADS))))
    api_key = os.environ.get("OCR_API_KEY", "").strip()
    return model_dir, model_name, threads, api_key


def load_line_ocr_engine(model_dir: Path, threads: int) -> Any:
    """Import and initialize LineOCR from downloaded OpenThai2.1-OCR-Text directory."""
    model_dir_str = str(model_dir)
    if model_dir_str not in sys.path:
        sys.path.insert(0, model_dir_str)
    module = importlib.import_module("runtime.line_engine")
    return module.LineOCR(model_dir_str, threads=threads)


def verify_api_key(request: Request) -> None:
    """Verify optional OCR_API_KEY via Authorization Bearer or apikey header."""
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
            detail="Invalid or missing OCR API key.",
        )


def decode_image_data_uri(url: str) -> Image.Image:
    """Decode a base64 image data URI or raw base64 string into an RGB PIL Image."""
    raw_value = url.strip()
    if not raw_value:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Empty image_url payload.",
        )
    if raw_value.startswith("data:"):
        _, sep, encoded = raw_value.partition(",")
        if not sep or not encoded:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Malformed data URI in image_url.",
            )
    else:
        encoded = raw_value

    try:
        image_bytes = base64.b64decode(encoded, validate=True)
        return Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unable to decode image payload: {exc}",
        ) from exc


def extract_image_url_from_messages(messages: list[dict[str, Any]]) -> str:
    """Extract the most recent image_url string from OpenAI Vision chat messages."""
    for message in reversed(messages):
        content = message.get("content")
        if isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and part.get("type") == "image_url":
                    image_obj = part.get("image_url")
                    if isinstance(image_obj, dict) and image_obj.get("url"):
                        return str(image_obj["url"])
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="No image_url content found in messages.",
    )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Load OpenThai2.1-OCR-Text LineOCR engine once on startup."""
    model_dir, model_name, threads, api_key = get_ocr_config()
    app.state.model_dir = model_dir
    app.state.model_name = model_name
    app.state.threads = threads
    app.state.api_key = api_key
    if getattr(app.state, "ocr_engine", None) is None:
        app.state.ocr_engine = load_line_ocr_engine(model_dir, threads)
    yield


app = FastAPI(
    title="OpenThai 2.1 OCR Text HTTP Service",
    version="2.1.0",
    lifespan=lifespan,
)


@app.get("/health")
async def health(request: Request) -> dict[str, Any]:
    """Liveness and model configuration endpoint."""
    return {
        "status": "healthy",
        "model": getattr(request.app.state, "model_name", DEFAULT_MODEL_NAME),
        "model_dir": str(getattr(request.app.state, "model_dir", DEFAULT_MODEL_DIR)),
        "threads": getattr(request.app.state, "threads", DEFAULT_THREADS),
    }


@app.get("/v1/models")
async def list_models(request: Request) -> dict[str, Any]:
    """OpenAI-compatible model listing endpoint."""
    verify_api_key(request)
    model_name = getattr(request.app.state, "model_name", DEFAULT_MODEL_NAME)
    return {
        "object": "list",
        "data": [{"id": model_name, "object": "model", "owned_by": "iapp"}],
    }


@app.post("/v1/chat/completions")
async def chat_completions(request: Request) -> dict[str, Any]:
    """OpenAI Vision-compatible OCR endpoint reading image_url from chat messages."""
    verify_api_key(request)
    body = await request.json()
    messages = body.get("messages")
    if not isinstance(messages, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Request body must contain a 'messages' list.",
        )

    image_url = extract_image_url_from_messages(messages)
    image = decode_image_data_uri(image_url)
    engine = request.app.state.ocr_engine
    result = await asyncio.to_thread(engine.read, image)
    extracted_text = str(result.get("text", "") if isinstance(result, dict) else "")

    model_name = str(
        body.get("model") or getattr(request.app.state, "model_name", DEFAULT_MODEL_NAME)
    )
    return {
        "id": f"ocr-{uuid4().hex[:12]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model_name,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": extracted_text},
                "finish_reason": "stop",
            }
        ],
    }


@app.post("/ocr")
async def ocr_upload(request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    """Direct multipart image upload OCR endpoint returning text and line boxes."""
    verify_api_key(request)
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded image file is empty.",
        )
    try:
        image = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid image file: {exc}",
        ) from exc

    engine = request.app.state.ocr_engine
    result = await asyncio.to_thread(engine.read, image)
    if not isinstance(result, dict):
        return {"text": str(result), "lines": []}
    return {
        "text": str(result.get("text", "")),
        "lines": list(result.get("lines", [])),
    }
