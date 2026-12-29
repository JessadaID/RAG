"""OpenThai 2.1 OCR Markdown provider via OpenAI-compatible Vision API."""

import asyncio
import base64
import io
import re
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pypdfium2 as pdfium
from PIL import Image

from app.core.config import OCR_MAX_IMAGE_SIDE_PX, OCR_MAX_RETRIES, Settings
from app.core.exceptions import ProviderError
from app.providers.base import OCRPageResult, PageProgressCallback

OPENTHAI_OCR_PROMPT = (
    "Convert this document page into clean structured Markdown. "
    "Preserve reading order, headings (#), lists, HTML tables (<table> with rowspan/colspan), "
    "and mathematical formulas in LaTeX ($$...$$). Skip blank pages."
)

_CODE_FENCE_RE = re.compile(
    r"^\s*```(?:markdown|md)?\s*\n?(.*?)\n?```\s*$",
    re.DOTALL | re.IGNORECASE,
)
_HTML_TABLE_RE = re.compile(r"<table\b", re.IGNORECASE)
_GFM_TABLE_RE = re.compile(r"^\|.+\|\s*$\n^\|[\s:|-]+\|\s*$", re.MULTILINE)
_MATH_RE = re.compile(r"\$\$.+?\$\$", re.DOTALL)
_PDFIUM_LOCK = threading.Lock()


class _RetryableOCRError(Exception):
    """Internal marker for transient OCR errors that should be retried."""


def normalize_openthai_markdown(text: str) -> str:
    """Normalize Thai Sara Am and strip accidental outer Markdown code fences."""
    if not text:
        return ""
    cleaned = text.replace("\u0e4d\u0e32", "\u0e33").strip()
    fence_match = _CODE_FENCE_RE.match(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    return cleaned


def detect_markdown_features(markdown: str) -> tuple[bool, bool]:
    """Return (has_tables, has_math) flags for extracted Markdown."""
    has_tables = bool(_HTML_TABLE_RE.search(markdown) or _GFM_TABLE_RE.search(markdown))
    has_math = bool(_MATH_RE.search(markdown))
    return has_tables, has_math


def render_pdf_page_to_jpeg_bytes(
    pdf_path: Path,
    page_index: int,
    dpi: int = 150,
    max_side: int = 1600,
    quality: int = 85,
) -> bytes:
    """Render a single 0-indexed PDF page to JPEG bytes on demand without writing to disk."""
    with _PDFIUM_LOCK:
        pdf_doc = pdfium.PdfDocument(str(pdf_path))
        try:
            if page_index < 0 or page_index >= len(pdf_doc):
                raise IndexError(f"Page index {page_index} out of range.")
            page = pdf_doc[page_index]
            try:
                bitmap = page.render(scale=dpi / 72.0)
                pil_image: Image.Image = bitmap.to_pil().convert("RGB")
                width, height = pil_image.size
                longest = max(width, height)
                if longest > max_side:
                    ratio = max_side / float(longest)
                    pil_image = pil_image.resize(
                        (max(1, int(width * ratio)), max(1, int(height * ratio))),
                        Image.Resampling.LANCZOS,
                    )
                buffer = io.BytesIO()
                pil_image.save(buffer, format="JPEG", quality=quality, optimize=True)
                return buffer.getvalue()
            finally:
                page.close()
        finally:
            pdf_doc.close()


def render_pdf_page_to_data_uri(
    pdf_doc: pdfium.PdfDocument,
    page_index: int,
    dpi: int = 200,
    max_side: int = OCR_MAX_IMAGE_SIDE_PX,
) -> str:
    """Render a PDF page to an RGB PNG data URI bounded by max_side pixels."""
    page = pdf_doc[page_index]
    try:
        scale = dpi / 72.0
        bitmap = page.render(scale=scale)
        pil_image: Image.Image = bitmap.to_pil().convert("RGB")
        width, height = pil_image.size
        longest = max(width, height)
        if longest > max_side:
            ratio = max_side / float(longest)
            pil_image = pil_image.resize(
                (max(1, int(width * ratio)), max(1, int(height * ratio))),
                Image.Resampling.LANCZOS,
            )
        buffer = io.BytesIO()
        pil_image.save(buffer, format="PNG", optimize=True)
        encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
        return f"data:image/png;base64,{encoded}"
    finally:
        page.close()


class OpenThaiOCRProvider:
    """Calls OpenThai 2.1 OCR Markdown over an OpenAI-compatible Vision endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = settings.ocr_api_base_url.rstrip("/")
        self.api_key = settings.ocr_api_key.strip()
        self.model = settings.ocr_model
        self.dpi = settings.ocr_render_dpi
        self.timeout = settings.ocr_timeout_seconds

    def _build_headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
            headers["apikey"] = self.api_key
        return headers

    async def _ocr_single_page(self, page_number: int, data_uri: str) -> OCRPageResult:
        url = f"{self.base_url}/chat/completions"
        payload = {
            "model": self.model,
            "temperature": 0.0,
            "max_tokens": 4096,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": OPENTHAI_OCR_PROMPT},
                        {"type": "image_url", "image_url": {"url": data_uri}},
                    ],
                }
            ],
        }

        started = time.perf_counter()
        last_error: Exception | None = None
        for attempt in range(1, OCR_MAX_RETRIES + 1):
            try:
                response = await self.http_client.post(
                    url,
                    json=payload,
                    headers=self._build_headers(),
                    timeout=self.timeout,
                )
                if response.status_code >= 500 or response.status_code == 429:
                    detail = response.text[:300]
                    raise _RetryableOCRError(
                        f"OpenThai OCR server returned {response.status_code}: {detail}"
                    )
                if response.status_code >= 400:
                    raise ProviderError(
                        f"OpenThai OCR rejected page {page_number}: {response.text[:300]}"
                    )
                data = response.json()
                raw_content = str(data["choices"][0]["message"].get("content") or "")
                markdown = normalize_openthai_markdown(raw_content)
                has_tables, has_math = detect_markdown_features(markdown)
                duration_ms = int((time.perf_counter() - started) * 1000)
                return OCRPageResult(
                    page_number=page_number,
                    markdown_content=markdown,
                    char_count=len(markdown),
                    has_tables=has_tables,
                    has_math=has_math,
                    duration_ms=duration_ms,
                )
            except (httpx.TimeoutException, httpx.TransportError, _RetryableOCRError) as exc:
                last_error = exc
                if attempt < OCR_MAX_RETRIES:
                    await asyncio.sleep(float(attempt))
                    continue
                break

        error_detail = repr(last_error) if last_error is not None else "unknown error"
        raise ProviderError(
            f"OpenThai 2.1 OCR failed on page {page_number} after {OCR_MAX_RETRIES} attempts: "
            f"{error_detail}"
        )

    async def extract_pages(
        self,
        pdf_path: Path,
        on_page_done: PageProgressCallback | None = None,
    ) -> list[OCRPageResult]:
        """Render each PDF page sequentially and extract Markdown via OpenThai 2.1 OCR."""
        if not pdf_path.exists():
            raise ProviderError(f"PDF file not found on disk: {pdf_path}")

        pdf_doc = pdfium.PdfDocument(str(pdf_path))
        results: list[OCRPageResult] = []
        try:
            total_pages = len(pdf_doc)
            for idx in range(total_pages):
                page_number = idx + 1
                data_uri = await asyncio.to_thread(
                    render_pdf_page_to_data_uri,
                    pdf_doc,
                    idx,
                    self.dpi,
                )
                page_result = await self._ocr_single_page(page_number, data_uri)
                results.append(page_result)
                if on_page_done is not None:
                    await on_page_done(page_number, total_pages, page_result)
        finally:
            pdf_doc.close()

        return results

    async def health_check(self) -> dict[str, Any]:
        """Check whether the OpenThai 2.1 OpenAI-compatible server is reachable."""
        url = f"{self.base_url}/models"
        try:
            response = await self.http_client.get(url, headers=self._build_headers(), timeout=5.0)
            if response.status_code == 200:
                return {"status": "healthy", "base_url": self.base_url, "model": self.model}
            return {
                "status": "degraded",
                "base_url": self.base_url,
                "detail": f"HTTP {response.status_code}",
            }
        except Exception as exc:
            return {"status": "unhealthy", "base_url": self.base_url, "detail": str(exc)}
