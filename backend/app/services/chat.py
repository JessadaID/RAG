"""Multi-turn RAG chat orchestration with parallel Prompt Guard, Query Rewriter, and SSE."""

import asyncio
import json
import re
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import (
    DEFAULT_COLLECTION_MAX_TOKENS,
    DEFAULT_COLLECTION_TOP_K,
    DEFAULT_MAX_CONTEXT_CHARS,
    DEFAULT_MAX_HISTORY_MESSAGE_CHARS,
    MAX_HISTORY_TURNS,
    Settings,
)
from app.core.exceptions import NotFoundError
from app.models import ChatMessage, ChatSession, Collection
from app.providers.base import (
    LLMProvider,
    PromptGuardProvider,
    PromptGuardResult,
    QueryRewriteResult,
    QueryRewriterProvider,
)
from app.providers.prompt_guard import DisabledPromptGuard
from app.providers.query_rewriter import DisabledQueryRewriter
from app.schemas.chat import ChatStreamRequest, CitationItem
from app.services.retrieval import RetrievalService, RetrievedParent

_THAI_CHAR_RE = re.compile(r"[\u0E00-\u0E7F]")
_CONTEXT_SEPARATOR = "\n\n---\n\n"
_TRUNCATED_SUFFIX = "\n... [truncated]"
_HISTORY_TRUNCATED_SUFFIX = "... [truncated]"
_MIN_CONTEXT_BODY_CHARS = 120

PROMPT_GUARD_BLOCKED_MESSAGE_TH = (
    "ขออภัย ระบบไม่สามารถดำเนินการตามคำขอนี้ได้เนื่องจากไม่เป็นไปตามนโยบายความปลอดภัย"
)
PROMPT_GUARD_BLOCKED_MESSAGE_EN = (
    "Sorry, I cannot process this request because it violates our safety policy."
)
NO_CONTEXT_MESSAGE_TH = (
    "ขออภัย ไม่พบข้อมูลที่เกี่ยวข้องกับคำถามนี้ในเอกสารของชุดข้อมูลปัจจุบัน "
    "กรุณาลองระบุคำสำคัญเพิ่มเติมหรือตรวจสอบเอกสารในฐานความรู้"
)
NO_CONTEXT_MESSAGE_EN = (
    "Sorry, I could not find relevant information for this question in the current "
    "knowledge base collection. Please try refining your query or checking uploaded documents."
)

RAG_SYSTEM_PROMPT = """You are an accurate, helpful Thai/English Knowledge Base assistant.
Answer the user's question strictly based on the numbered Context Sources below.
Rules:
1. Cite supporting sources inline using [1], [2], etc. matching the source numbers.
2. Preserve numerical figures, table relationships, and LaTeX formulas ($$...$$) accurately.
3. If the context lacks enough information to answer, state what is missing without inventing facts.
4. Reply in the same language as the user's question (Thai if asked in Thai).
5. Resolve pronouns and follow-up references using the conversation history,
   while grounding all factual claims strictly in the Context Sources."""


def format_sse_event(event: str, data: dict[str, Any]) -> str:
    """Format a single Server-Sent Event frame."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def format_guard_refusal(question: str) -> str:
    """Return a polite safety refusal message matching the user's language."""
    if _THAI_CHAR_RE.search(question):
        return PROMPT_GUARD_BLOCKED_MESSAGE_TH
    return PROMPT_GUARD_BLOCKED_MESSAGE_EN


def format_no_context_message(question: str) -> str:
    """Return a polite no-context refusal message matching the user's language."""
    if _THAI_CHAR_RE.search(question):
        return NO_CONTEXT_MESSAGE_TH
    return NO_CONTEXT_MESSAGE_EN


def build_citations(parents: list[RetrievedParent]) -> list[CitationItem]:
    """Convert retrieved parent chunks into numbered citation objects."""
    citations: list[CitationItem] = []
    for idx, parent in enumerate(parents, start=1):
        citations.append(
            CitationItem(
                index=idx,
                document_id=parent.document_id,
                filename=parent.filename,
                page_number=parent.page_number,
                page_end=parent.page_end,
                heading_path=parent.heading_path,
                snippet=parent.snippet[:400],
                parent_content=parent.parent_content,
                score=round(parent.score, 6),
            )
        )
    return citations


def build_context_block(
    parents: list[RetrievedParent],
    *,
    max_chars: int = DEFAULT_MAX_CONTEXT_CHARS,
) -> str:
    """Build numbered context text block capped within the configured character budget."""
    if not parents:
        return "No relevant documents found in this collection."

    sections: list[str] = []
    remaining = max(0, max_chars)

    for idx, parent in enumerate(parents, start=1):
        sep_cost = len(_CONTEXT_SEPARATOR) if sections else 0
        if remaining <= sep_cost:
            break

        header = (
            f"[{idx}] Source: {parent.filename} | Page: {parent.page_number}"
            + (f"-{parent.page_end}" if parent.page_end != parent.page_number else "")
            + (f" | Section: {parent.heading_path}" if parent.heading_path else "")
        )
        section = f"{header}\n{parent.parent_content}"
        needed = sep_cost + len(section)
        if needed <= remaining:
            sections.append(section)
            remaining -= needed
            continue

        min_overhead = sep_cost + len(header) + 1 + len(_TRUNCATED_SUFFIX)
        body_budget = remaining - min_overhead
        if not sections or body_budget >= _MIN_CONTEXT_BODY_CHARS:
            safe_budget = max(0, body_budget)
            clipped_body = parent.parent_content[:safe_budget].rstrip()
            sections.append(f"{header}\n{clipped_body}{_TRUNCATED_SUFFIX}")
        break

    return _CONTEXT_SEPARATOR.join(sections)


def truncate_history_messages(
    history: list[dict[str, str]],
    *,
    max_turns: int = MAX_HISTORY_TURNS,
    max_message_chars: int = DEFAULT_MAX_HISTORY_MESSAGE_CHARS,
) -> list[dict[str, str]]:
    """Slice recent history turns and clip oversized historical messages to bound prompt size."""
    trimmed: list[dict[str, str]] = []
    for item in history[-max_turns:]:
        content = str(item.get("content") or "")
        if len(content) > max_message_chars:
            keep = max(0, max_message_chars - len(_HISTORY_TRUNCATED_SUFFIX))
            content = f"{content[:keep].rstrip()}{_HISTORY_TRUNCATED_SUFFIX}"
        trimmed.append({"role": str(item.get("role") or "user"), "content": content})
    return trimmed


class ChatService:
    """Handles multi-turn RAG conversations, guardrails, query rewriting, and SSE streaming."""

    def __init__(
        self,
        settings: Settings,
        llm_provider: LLMProvider,
        retrieval_service: RetrievalService,
        prompt_guard: PromptGuardProvider | None = None,
        query_rewriter: QueryRewriterProvider | None = None,
    ) -> None:
        self.settings = settings
        self.llm_provider = llm_provider
        self.retrieval_service = retrieval_service
        self.prompt_guard = prompt_guard or DisabledPromptGuard()
        self.query_rewriter = query_rewriter or DisabledQueryRewriter()

    async def _build_guard_blocked_frames(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
        model: str,
        raw_question: str,
        guard_result: PromptGuardResult,
        started: float,
    ) -> list[str]:
        cleaned_question = raw_question.strip()
        refusal_text = format_guard_refusal(cleaned_question)
        latency_ms = int((time.perf_counter() - started) * 1000)
        assistant_msg = ChatMessage(
            session_id=chat_session_id,
            role="assistant",
            content=refusal_text,
            rewritten_query=cleaned_question,
            citations_json=[],
            latency_ms=latency_ms,
        )
        session.add(assistant_msg)
        await session.commit()
        return [
            format_sse_event(
                "meta",
                {
                    "session_id": str(chat_session_id),
                    "model": model,
                    "rewritten_query": cleaned_question,
                    "was_rewritten": False,
                    "rewrite_latency_ms": 0,
                    "rewrite_fallback": False,
                    "guard_blocked": True,
                    "guard_categories": list(guard_result.categories),
                },
            ),
            format_sse_event("citations", {"citations": []}),
            format_sse_event("token", {"delta": refusal_text}),
            format_sse_event(
                "done",
                {
                    "message_id": str(assistant_msg.id),
                    "latency_ms": latency_ms,
                    "token_usage": None,
                },
            ),
        ]

    async def _build_no_context_frames(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
        model: str,
        raw_question: str,
        effective_query: str,
        rewrite_result: QueryRewriteResult,
        started: float,
    ) -> list[str]:
        refusal_text = format_no_context_message(raw_question)
        latency_ms = int((time.perf_counter() - started) * 1000)
        assistant_msg = ChatMessage(
            session_id=chat_session_id,
            role="assistant",
            content=refusal_text,
            rewritten_query=effective_query,
            citations_json=[],
            latency_ms=latency_ms,
        )
        session.add(assistant_msg)
        await session.commit()
        return [
            format_sse_event(
                "meta",
                {
                    "session_id": str(chat_session_id),
                    "model": model,
                    "rewritten_query": effective_query,
                    "was_rewritten": rewrite_result.was_rewritten,
                    "rewrite_latency_ms": rewrite_result.latency_ms,
                    "rewrite_fallback": rewrite_result.fallback_used,
                    "no_context_refusal": True,
                },
            ),
            format_sse_event("citations", {"citations": []}),
            format_sse_event("token", {"delta": refusal_text}),
            format_sse_event(
                "done",
                {
                    "message_id": str(assistant_msg.id),
                    "latency_ms": latency_ms,
                    "token_usage": None,
                },
            ),
        ]

    async def stream_answer(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
        request: ChatStreamRequest,
    ) -> AsyncIterator[str]:
        """Execute RAG pipeline and yield SSE frames."""
        started = time.perf_counter()

        chat_session = await session.get(ChatSession, chat_session_id)
        if chat_session is None:
            raise NotFoundError(f"Chat session {chat_session_id} not found.")
        collection = await session.get(Collection, chat_session.collection_id)
        if collection is None:
            raise NotFoundError(f"Collection {chat_session.collection_id} not found.")

        col_cfg = collection.settings_json or {}
        model = (
            request.model
            or chat_session.model
            or col_cfg.get("groq_model")
            or self.settings.effective_llm_model
        ).strip()
        temperature = (
            request.temperature
            if request.temperature is not None
            else float(col_cfg.get("temperature", 0.2))
        )
        max_tokens = (
            request.max_tokens
            if request.max_tokens is not None
            else int(col_cfg.get("max_tokens", DEFAULT_COLLECTION_MAX_TOKENS))
        )
        top_k = (
            request.top_k
            if request.top_k is not None
            else int(col_cfg.get("top_k", DEFAULT_COLLECTION_TOP_K))
        )
        dense_weight = (
            request.dense_weight
            if request.dense_weight is not None
            else float(col_cfg.get("dense_weight", 0.6))
        )
        lexical_weight = (
            request.lexical_weight
            if request.lexical_weight is not None
            else float(col_cfg.get("lexical_weight", 0.4))
        )
        use_reranker = (
            request.use_reranker
            if request.use_reranker is not None
            else bool(col_cfg.get("use_reranker", False))
        )

        # Load recent conversation history before adding the new turn
        history_res = await session.execute(
            select(ChatMessage)
            .where(ChatMessage.session_id == chat_session.id)
            .order_by(ChatMessage.created_at.desc())
            .limit(MAX_HISTORY_TURNS * 2)
        )
        history_rows = list(reversed(history_res.scalars().all()))
        history_dicts = [{"role": m.role, "content": m.content} for m in history_rows]

        # Save user message
        user_msg = ChatMessage(session_id=chat_session.id, role="user", content=request.question)
        session.add(user_msg)
        if chat_session.title == "New Chat":
            chat_session.title = request.question.strip()[:60] or "New Chat"
        await session.commit()

        # Run Input Prompt Guard and Query Rewriter in parallel to minimize TTFB
        guard_result, rewrite_result = await asyncio.gather(
            self.prompt_guard.check_prompt(request.question),
            self.query_rewriter.rewrite_query(request.question, history_dicts),
        )
        if not guard_result.is_safe:
            for frame in await self._build_guard_blocked_frames(
                session, chat_session.id, model, request.question, guard_result, started
            ):
                yield frame
            return

        effective_query = rewrite_result.rewritten_query or request.question.strip()
        parents = await self.retrieval_service.search(
            session,
            collection.id,
            effective_query,
            top_k=top_k,
            dense_weight=dense_weight,
            lexical_weight=lexical_weight,
            use_reranker=use_reranker,
        )
        if not parents and self.settings.no_context_refusal_enabled:
            for frame in await self._build_no_context_frames(
                session,
                chat_session.id,
                model,
                request.question,
                effective_query,
                rewrite_result,
                started,
            ):
                yield frame
            return

        citations = build_citations(parents)
        citations_serialized = [c.model_dump(mode="json") for c in citations]

        yield format_sse_event(
            "meta",
            {
                "session_id": str(chat_session.id),
                "model": model,
                "rewritten_query": effective_query,
                "was_rewritten": rewrite_result.was_rewritten,
                "rewrite_latency_ms": rewrite_result.latency_ms,
                "rewrite_fallback": rewrite_result.fallback_used,
            },
        )
        yield format_sse_event("citations", {"citations": citations_serialized})

        context_block = build_context_block(
            parents,
            max_chars=self.settings.llm_max_context_chars,
        )
        system_prompt = f"{RAG_SYSTEM_PROMPT}\n\nContext Sources:\n{context_block}"
        llm_messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_prompt}
        ]
        llm_messages.extend(
            truncate_history_messages(
                history_dicts,
                max_turns=MAX_HISTORY_TURNS,
                max_message_chars=self.settings.llm_max_history_message_chars,
            )
        )
        llm_messages.append({"role": "user", "content": request.question})

        answer_parts: list[str] = []
        usage_data: dict[str, Any] | None = None

        try:
            async for chunk in self.llm_provider.stream_chat(
                llm_messages,
                model=model,
                temperature=temperature,
                max_tokens=max_tokens,
            ):
                if chunk.delta:
                    answer_parts.append(chunk.delta)
                    yield format_sse_event("token", {"delta": chunk.delta})
                if chunk.usage:
                    usage_data = dict(chunk.usage)
        except Exception as exc:
            yield format_sse_event("error", {"detail": str(exc)})
            return

        full_answer = "".join(answer_parts).strip()
        latency_ms = int((time.perf_counter() - started) * 1000)

        assistant_msg = ChatMessage(
            session_id=chat_session.id,
            role="assistant",
            content=full_answer,
            rewritten_query=effective_query,
            citations_json=citations_serialized,
            latency_ms=latency_ms,
            token_usage_json=usage_data,
        )
        session.add(assistant_msg)
        await session.commit()

        yield format_sse_event(
            "done",
            {
                "message_id": str(assistant_msg.id),
                "latency_ms": latency_ms,
                "token_usage": usage_data,
            },
        )
