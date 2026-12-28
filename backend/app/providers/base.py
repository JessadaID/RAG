"""Provider abstractions and shared data transfer objects."""

from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol


@dataclass(slots=True)
class OCRPageResult:
    """Extracted Markdown result for a single PDF page."""

    page_number: int
    markdown_content: str
    char_count: int
    has_tables: bool
    has_math: bool
    duration_ms: int


@dataclass(slots=True)
class LLMToolCall:
    """Completed tool call request emitted by an LLM provider."""

    id: str
    name: str
    arguments: str


@dataclass(slots=True)
class LLMStreamChunk:
    """Single streaming token delta, tool call batch, or final usage summary."""

    delta: str = ""
    finish_reason: str | None = None
    usage: dict[str, Any] | None = None
    tool_calls: list[LLMToolCall] | None = None


@dataclass(slots=True)
class RerankCandidate:
    """Candidate chunk passed into a reranker."""

    id: str
    text: str
    score: float
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class RerankResult:
    """Reranked candidate score."""

    id: str
    score: float


@dataclass(slots=True)
class PromptGuardResult:
    """Prompt safety evaluation result."""

    is_safe: bool
    safety_level: str
    categories: tuple[str, ...] = ()
    latency_ms: int = 0


@dataclass(slots=True)
class QueryRewriteResult:
    """Outcome of rewriting/normalizing a user query for retrieval."""

    rewritten_query: str
    was_rewritten: bool
    latency_ms: int = 0
    fallback_used: bool = False
    error: str | None = None


PageProgressCallback = Callable[[int, int, OCRPageResult], Awaitable[None]]


class OCRProvider(Protocol):
    """Contract for PDF-to-Markdown OCR providers."""

    async def extract_pages(
        self,
        pdf_path: Path,
        on_page_done: PageProgressCallback | None = None,
    ) -> list[OCRPageResult]:
        """Extract Markdown for each page of a PDF."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify OCR server reachability."""
        ...


class EmbeddingProvider(Protocol):
    """Contract for dense embedding providers."""

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        """Return dense vectors matching EMBEDDING_DIMENSION."""
        ...

    async def embed_query(self, query: str) -> list[float]:
        """Return dense vector for a single search query."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify embedding service availability."""
        ...


class LLMProvider(Protocol):
    """Contract for chat streaming LLM providers."""

    def stream_chat(
        self,
        messages: list[dict[str, Any]],
        model: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Stream assistant response tokens."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify LLM credentials/service availability."""
        ...


class RerankerProvider(Protocol):
    """Contract for optional cross-encoder rerankers."""

    async def rerank(
        self,
        query: str,
        candidates: list[RerankCandidate],
        top_n: int,
    ) -> list[RerankResult]:
        """Score and return top_n candidates ordered by relevance."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify reranker service availability."""
        ...


class PromptGuardProvider(Protocol):
    """Contract for optional prompt safety / injection guard providers."""

    async def check_prompt(self, text: str) -> PromptGuardResult:
        """Evaluate whether a user prompt is safe to process."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify prompt guard availability."""
        ...


class QueryRewriterProvider(Protocol):
    """Contract for LLM-based query normalization and multi-turn rewriting."""

    async def rewrite_query(
        self,
        question: str,
        history: list[dict[str, str]],
    ) -> QueryRewriteResult:
        """Rewrite a user question into a standalone search query."""
        ...

    async def health_check(self) -> dict[str, Any]:
        """Verify query rewriter endpoint availability."""
        ...
