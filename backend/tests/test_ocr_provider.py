"""Tests for OpenThai 2.1 OCR provider normalization, feature flags, and HTTP payloads."""

import httpx

from app.core.config import Settings
from app.providers.ocr import (
    OpenThaiOCRProvider,
    detect_markdown_features,
    normalize_openthai_markdown,
)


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
            ocr_model="openthai2.1-ocr-markdown",
        )
        provider = OpenThaiOCRProvider(client, settings)
        result = await provider._ocr_single_page(1, "data:image/png;base64,AAAA")

    assert captured["url"] == "http://ocr.local/v1/chat/completions"
    assert result.page_number == 1
    assert result.has_math is True
    assert result.has_tables is False
    assert "x^2 + y^2 = z^2" in result.markdown_content
