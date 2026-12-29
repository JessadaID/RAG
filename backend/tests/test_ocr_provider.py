"""Tests for OpenThai 2.1 OCR provider and ocr_service HTTP microservice."""

import base64
import importlib.util
import io
from pathlib import Path
from typing import Any

import httpx
from httpx import ASGITransport, AsyncClient
from PIL import Image

from app.core.config import Settings
from app.providers.ocr import (
    OpenThaiOCRProvider,
    detect_markdown_features,
    normalize_openthai_markdown,
)


def _load_ocr_service_module() -> Any:
    server_path = Path(__file__).resolve().parents[2] / "ocr_service" / "server.py"
    spec = importlib.util.spec_from_file_location("ocr_service_server", server_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _make_png_data_uri() -> str:
    img = Image.new("RGB", (16, 16), color=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def test_normalize_thai_sara_am_and_fence() -> None:
    raw = "```markdown\n# ค\u0e4d\u0e32ชี้แจง\n\n<table><tr><td>OK</td></tr></table>\n```"
    cleaned = normalize_openthai_markdown(raw)
    assert cleaned.startswith("# คำชี้แจง")
    assert "```" not in cleaned
    has_tables, has_math = detect_markdown_features(cleaned)
    assert has_tables is True
    assert has_math is False


async def test_ocr_single_page_calls_openai_vision_format() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["headers"] = dict(request.headers)
        captured["body"] = request.content.decode("utf-8")
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "# หัวข้อ\n\n$$x^2 + y^2 = z^2$$"
                        }
                    }
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        settings = Settings(
            ocr_api_base_url="http://ocr.local/v1",
            ocr_api_key="secret-key",
            ocr_model="openthai2.1-ocr-text",
        )
        provider = OpenThaiOCRProvider(client, settings)
        result = await provider._ocr_single_page(1, "data:image/png;base64,AAAA")

    assert captured["url"] == "http://ocr.local/v1/chat/completions"
    assert result.page_number == 1
    assert result.has_math is True
    assert result.has_tables is False
    assert "x^2 + y^2 = z^2" in result.markdown_content


async def test_ocr_service_openai_vision_and_api_key_auth() -> None:
    ocr_mod = _load_ocr_service_module()
    ocr_app = ocr_mod.app

    class _FakeLineOCR:
        def read(self, image: Image.Image) -> dict[str, Any]:
            assert image.mode == "RGB"
            return {
                "text": "เอกสารทดสอบภาษาไทย",
                "lines": [
                    {"text": "เอกสารทดสอบภาษาไทย", "confidence": 0.99, "box": [0, 0, 10, 10]}
                ],
            }

    ocr_app.state.ocr_engine = _FakeLineOCR()
    ocr_app.state.model_name = "openthai2.1-ocr-text"
    ocr_app.state.model_dir = Path("/models/OpenThai2.1-OCR-Text")
    ocr_app.state.threads = 2
    ocr_app.state.api_key = "test-secret"

    data_uri = _make_png_data_uri()
    async with AsyncClient(transport=ASGITransport(app=ocr_app), base_url="http://ocr") as client:
        health = await client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "healthy"

        unauth = await client.get("/v1/models")
        assert unauth.status_code == 401

        models = await client.get("/v1/models", headers={"Authorization": "Bearer test-secret"})
        assert models.status_code == 200
        assert models.json()["data"][0]["id"] == "openthai2.1-ocr-text"

        res = await client.post(
            "/v1/chat/completions",
            headers={"apikey": "test-secret"},
            json={
                "model": "openthai2.1-ocr-text",
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": "OCR"},
                            {"type": "image_url", "image_url": {"url": data_uri}},
                        ],
                    }
                ],
            },
        )
        assert res.status_code == 200
        assert res.json()["choices"][0]["message"]["content"] == "เอกสารทดสอบภาษาไทย"


async def test_ocr_fails_fast_on_4xx_and_retries_on_5xx() -> None:
    import pytest

    from app.core.config import OCR_MAX_RETRIES
    from app.core.exceptions import ProviderError

    attempts_401 = 0

    async def handler_401(request: httpx.Request) -> httpx.Response:
        nonlocal attempts_401
        _ = request
        attempts_401 += 1
        return httpx.Response(401, text="Unauthorized")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_401)) as client:
        provider = OpenThaiOCRProvider(
            client, Settings(ocr_api_base_url="http://ocr.local/v1", ocr_model="m")
        )
        with pytest.raises(ProviderError, match="rejected page 1"):
            await provider._ocr_single_page(1, "data:image/png;base64,AAAA")
    assert attempts_401 == 1

    attempts_500 = 0

    async def handler_500(request: httpx.Request) -> httpx.Response:
        nonlocal attempts_500
        _ = request
        attempts_500 += 1
        return httpx.Response(500, text="Server error")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_500)) as client:
        provider = OpenThaiOCRProvider(
            client, Settings(ocr_api_base_url="http://ocr.local/v1", ocr_model="m")
        )
        with pytest.raises(ProviderError, match=f"after {OCR_MAX_RETRIES} attempts"):
            await provider._ocr_single_page(1, "data:image/png;base64,AAAA")
    assert attempts_500 == OCR_MAX_RETRIES
