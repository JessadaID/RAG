"""Multi-turn RAG chat orchestration with zero-LLM query context planning, Redis cache, and SSE."""

import asyncio
import json
import re
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import MAX_HISTORY_TURNS, Settings
from app.core.exceptions import NotFoundError
from app.core.redis import CacheService
from app.models import ChatMessage, ChatSession, Collection
from app.providers.base import LLMProvider, PromptGuardProvider, PromptGuardResult
from app.providers.prompt_guard import DisabledPromptGuard
from app.schemas.chat import ChatStreamRequest, CitationItem
from app.services.query_context import QueryContextPlan, build_query_context_plan
from app.services.retrieval import RetrievalService, RetrievedParent

_THAI_CHAR_RE = re.compile(r"[\u0E00-\u0E7F]")
PROMPT_GUARD_BLOCKED_MESSAGE_TH = (
    "ขออภัย ระบบไม่สามารถดำเนินการตามคำขอนี้ได้เนื่องจากไม่เป็นไปตามนโยบายความปลอดภัย"
)
PROMPT_GUARD_BLOCKED_MESSAGE_EN = (
    "Sorry, I cannot process this request because it violates our safety policy."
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


def build_context_block(parents: list[RetrievedParent]) -> str:
    """Build numbered context text block for the Groq system prompt."""
    if not parents:
        return "No relevant documents found in this collection."
    sections: list[str] = []
    for idx, parent in enumerate(parents, start=1):
        header = (
            f"[{idx}] Source: {parent.filename} | Page: {parent.page_number}"
            + (f"-{parent.page_end}" if parent.page_end != parent.page_number else "")
            + (f" | Section: {parent.heading_path}" if parent.heading_path else "")
        )
        sections.append(f"{header}\n{parent.parent_content}")
    return "\n\n---\n\n".join(sections)


class ChatService:
    """Handles multi-turn RAG conversations, caching, citations, and SSE streaming."""

    def __init__(
        self,
        settings: Settings,
        cache: CacheService,
        llm_provider: LLMProvider,
        retrieval_service: RetrievalService,
        prompt_guard: PromptGuardProvider | None = None,
    ) -> None:
        self.settings = settings
        self.cache = cache
        self.llm_provider = llm_provider
        self.retrieval_service = retrieval_service
        self.prompt_guard = prompt_guard or DisabledPromptGuard()

    async def _build_guard_blocked_frames(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
        model: str,
        query_plan: QueryContextPlan,
        guard_result: PromptGuardResult,
        started: float,
    ) -> list[str]:
        refusal_text = format_guard_refusal(query_plan.raw_query)
        latency_ms = int((time.perf_counter() - started) * 1000)
        assistant_msg = ChatMessage(
            session_id=chat_session_id,
            role="assistant",
            content=refusal_text,
            rewritten_query=query_plan.raw_query,
            citations_json=[],
            latency_ms=latency_ms,
            cache_hit=False,
        )
        session.add(assistant_msg)
        await session.commit()
        return [
            format_sse_event(
                "meta",
                {
                    "session_id": str(chat_session_id),
                    "model": model,
                    "rewritten_query": query_plan.raw_query,
                    "is_follow_up": query_plan.is_follow_up,
                    "cache_hit": False,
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
                    "cache_hit": False,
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
            or self.settings.groq_model
        ).strip()
        temperature = (
            request.temperature
            if request.temperature is not None
            else float(col_cfg.get("temperature", 0.2))
        )
        max_tokens = (
            request.max_tokens
            if request.max_tokens is not None
            else int(col_cfg.get("max_tokens", 2048))
        )
        top_k = request.top_k if request.top_k is not None else int(col_cfg.get("top_k", 5))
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
        col_cache = (
            request.use_cache
            if request.use_cache is not None
            else bool(col_cfg.get("use_cache", True))
        )
        allow_cache = self.cache.enabled and col_cache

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

        query_plan = build_query_context_plan(request.question, history_dicts)
        allow_cache = allow_cache and query_plan.allow_answer_cache

        cache_params = {
            "top_k": top_k,
            "dense_weight": dense_weight,
            "lexical_weight": lexical_weight,
            "use_reranker": use_reranker,
            "temperature": temperature,
        }
        cached_payload = (
            await self.cache.get_answer(collection.id, query_plan.raw_query, model, cache_params)
            if allow_cache
            else None
        )

        if cached_payload is not None:
            guard_result = await self.prompt_guard.check_prompt(request.question)
            if not guard_result.is_safe:
                for frame in await self._build_guard_blocked_frames(
                    session, chat_session.id, model, query_plan, guard_result, started
                ):
                    yield frame
                return

            citations_raw = cached_payload.get("citations", [])
            cached_text = str(cached_payload.get("content", ""))
            latency_ms = int((time.perf_counter() - started) * 1000)

            assistant_msg = ChatMessage(
                session_id=chat_session.id,
                role="assistant",
                content=cached_text,
                rewritten_query=query_plan.raw_query,
                citations_json=citations_raw,
                latency_ms=latency_ms,
                cache_hit=True,
            )
            session.add(assistant_msg)
            await session.commit()

            yield format_sse_event(
                "meta",
                {
                    "session_id": str(chat_session.id),
                    "model": model,
                    "rewritten_query": query_plan.raw_query,
                    "is_follow_up": query_plan.is_follow_up,
                    "cache_hit": True,
                },
            )
            yield format_sse_event("citations", {"citations": citations_raw})
            yield format_sse_event("token", {"delta": cached_text})
            yield format_sse_event(
                "done",
                {
                    "message_id": str(assistant_msg.id),
                    "latency_ms": latency_ms,
                    "cache_hit": True,
                    "token_usage": None,
                },
            )
            return

        guard_result, parents = await asyncio.gather(
            self.prompt_guard.check_prompt(request.question),
            self.retrieval_service.search(
                session,
                collection.id,
                query_plan.raw_query,
                top_k=top_k,
                dense_weight=dense_weight,
                lexical_weight=lexical_weight,
                use_reranker=use_reranker,
                context_queries=query_plan.context_user_queries,
                dense_weights=query_plan.dense_weights,
                lexical_query_override=query_plan.lexical_query,
            ),
        )
        if not guard_result.is_safe:
            for frame in await self._build_guard_blocked_frames(
                session, chat_session.id, model, query_plan, guard_result, started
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
                "rewritten_query": query_plan.raw_query,
                "is_follow_up": query_plan.is_follow_up,
                "cache_hit": False,
            },
        )
        yield format_sse_event("citations", {"citations": citations_serialized})

        context_block = build_context_block(parents)
        system_prompt = f"{RAG_SYSTEM_PROMPT}\n\nContext Sources:\n{context_block}"
        llm_messages: list[dict[str, str]] = [
            {"role": "system", "content": system_prompt}
        ]
        for h in history_dicts[-MAX_HISTORY_TURNS:]:
            llm_messages.append({"role": h["role"], "content": h["content"]})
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
                    usage_data = chunk.usage
        except Exception as exc:
            yield format_sse_event("error", {"detail": str(exc)})
            return

        full_answer = "".join(answer_parts).strip()
        latency_ms = int((time.perf_counter() - started) * 1000)

        assistant_msg = ChatMessage(
            session_id=chat_session.id,
            role="assistant",
            content=full_answer,
            rewritten_query=query_plan.raw_query,
            citations_json=citations_serialized,
            latency_ms=latency_ms,
            cache_hit=False,
            token_usage_json=usage_data,
        )
        session.add(assistant_msg)
        await session.commit()

        if allow_cache and full_answer:
            await self.cache.set_answer(
                collection.id,
                query_plan.raw_query,
                model,
                cache_params,
                {"content": full_answer, "citations": citations_serialized},
            )

        yield format_sse_event(
            "done",
            {
                "message_id": str(assistant_msg.id),
                "latency_ms": latency_ms,
                "cache_hit": False,
                "token_usage": usage_data,
            },
        )
