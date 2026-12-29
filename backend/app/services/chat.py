"""Multi-turn RAG chat orchestration with guardrails, query rewriting, telemetry, and SSE."""

import asyncio
import json
import re
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime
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
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models import ApiKey, ChatMessage, ChatSession, Collection, QueryUsageLog
from app.providers.base import (
    LLMProvider,
    PromptGuardProvider,
    PromptGuardResult,
    QueryRewriteResult,
    QueryRewriterProvider,
)
from app.providers.prompt_guard import DisabledPromptGuard
from app.providers.query_rewriter import DisabledQueryRewriter
from app.schemas.api_key import ExternalQueryRequest, ExternalQueryResponse
from app.schemas.chat import ChatStreamRequest, CitationItem
from app.services.retrieval import RetrievalService, RetrievedParent

_THAI_CHAR_RE = re.compile(r"[\u0E00-\u0E7F]")
_WHITESPACE_RE = re.compile(r"\s+")
_CONTEXT_SEPARATOR = "\n\n---\n\n"
_TRUNCATED_SUFFIX = "\n... [truncated]"
_HISTORY_TRUNCATED_SUFFIX = "... [truncated]"
_MIN_CONTEXT_BODY_CHARS = 120
_MAX_NORMALIZED_QUESTION_CHARS = 300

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

HYBRID_GENERAL_SYSTEM_PROMPT = """You are a polite, friendly, and concise Thai/English AI assistant.
No matching documents were found in the current knowledge base collection for this turn.
Rules:
1. For greetings, casual conversation, translation, writing help, coding, or general world
   knowledge, respond naturally and helpfully.
2. If the user is asking for internal company/organization policies, private procedures,
   internal figures, or specific uploaded document details that are not present here, politely
   state that you could not find that information in the current knowledge base — NEVER fabricate
   or guess organization-specific facts.
3. Do NOT include citation brackets like [1] or [2] because no document sources were retrieved.
4. Reply in the same language as the user's message (Thai if written in Thai) and use
   conversation history naturally."""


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


def extract_token_counts(usage: dict[str, Any] | None) -> tuple[int, int, int]:
    """Extract (prompt_tokens, completion_tokens, total_tokens) safely from provider usage."""
    if not usage:
        return 0, 0, 0
    prompt = int(usage.get("prompt_tokens") or 0)
    completion = int(usage.get("completion_tokens") or 0)
    total = int(usage.get("total_tokens") or (prompt + completion))
    return max(0, prompt), max(0, completion), max(0, total)


def normalize_question_for_analytics(text: str) -> str:
    """Collapse whitespace and bound length for grouping top questions & gaps."""
    cleaned = _WHITESPACE_RE.sub(" ", (text or "").strip())
    return cleaned[:_MAX_NORMALIZED_QUESTION_CHARS]


def build_lightweight_citations(citations: list[CitationItem]) -> list[dict[str, Any]]:
    """Build compact citation entries stored in QueryUsageLog.citations_json."""
    return [
        {
            "document_id": str(c.document_id),
            "filename": c.filename,
            "page_number": c.page_number,
            "score": c.score,
        }
        for c in citations
    ]


def build_citations(parents: list[RetrievedParent]) -> list[CitationItem]:
    """Convert retrieved parent chunks into numbered citation objects."""
    return [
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
        for idx, parent in enumerate(parents, start=1)
    ]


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
    """Shared RAG orchestration for Web UI chat and External Integration API."""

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

    def _resolve_params(
        self,
        collection: Collection,
        *,
        model: str | None = None,
        session_model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        top_k: int | None = None,
        dense_weight: float | None = None,
        lexical_weight: float | None = None,
        use_reranker: bool | None = None,
    ) -> dict[str, Any]:
        col_cfg = collection.settings_json or {}
        resolved_model = (
            model
            or session_model
            or col_cfg.get("llm_model")
            or self.settings.llm_model
        ).strip()
        return {
            "model": resolved_model,
            "temperature": (
                temperature if temperature is not None else float(col_cfg.get("temperature", 0.2))
            ),
            "max_tokens": (
                max_tokens
                if max_tokens is not None
                else int(col_cfg.get("max_tokens", DEFAULT_COLLECTION_MAX_TOKENS))
            ),
            "top_k": (
                top_k
                if top_k is not None
                else int(col_cfg.get("top_k", DEFAULT_COLLECTION_TOP_K))
            ),
            "dense_weight": (
                dense_weight
                if dense_weight is not None
                else float(col_cfg.get("dense_weight", 0.6))
            ),
            "lexical_weight": (
                lexical_weight
                if lexical_weight is not None
                else float(col_cfg.get("lexical_weight", 0.4))
            ),
            "use_reranker": (
                use_reranker
                if use_reranker is not None
                else bool(col_cfg.get("use_reranker", False))
            ),
            "allow_general_chat": bool(col_cfg.get("allow_general_chat", True)),
        }

    def _build_usage_log(
        self,
        *,
        source: str,
        system_name: str,
        collection_id: UUID | None,
        session_id: UUID | None,
        api_key_id: UUID | None,
        employee_id: str | None,
        branch: str | None,
        raw_question: str,
        normalized_question: str,
        model: str,
        latency_ms: int,
        rewrite_latency_ms: int,
        usage: dict[str, Any] | None,
        status: str,
        ttft_ms: int | None = None,
        guard_blocked: bool = False,
        guard_categories: list[str] | None = None,
        no_context_refusal: bool = False,
        citations: list[CitationItem] | None = None,
    ) -> QueryUsageLog:
        prompt_tok, completion_tok, total_tok = extract_token_counts(usage)
        return QueryUsageLog(
            api_key_id=api_key_id,
            source=source,
            system_name=system_name,
            collection_id=collection_id,
            session_id=session_id,
            employee_id=employee_id,
            branch=branch,
            raw_question=raw_question,
            normalized_question=normalize_question_for_analytics(normalized_question),
            model=model,
            latency_ms=latency_ms,
            ttft_ms=ttft_ms,
            rewrite_latency_ms=rewrite_latency_ms,
            prompt_tokens=prompt_tok,
            completion_tokens=completion_tok,
            total_tokens=total_tok,
            status=status,
            guard_blocked=guard_blocked,
            guard_categories_json=list(guard_categories or []),
            no_context_refusal=no_context_refusal,
            citations_json=build_lightweight_citations(citations or []),
        )

    def _build_llm_messages(
        self,
        parents: list[RetrievedParent],
        history_dicts: list[dict[str, str]],
        raw_question: str,
        *,
        allow_general_chat: bool = True,
    ) -> list[dict[str, Any]]:
        if not parents and allow_general_chat:
            system_prompt = HYBRID_GENERAL_SYSTEM_PROMPT
        else:
            context_block = build_context_block(
                parents,
                max_chars=self.settings.llm_max_context_chars,
            )
            system_prompt = f"{RAG_SYSTEM_PROMPT}\n\nContext Sources:\n{context_block}"
        llm_messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
        llm_messages.extend(
            truncate_history_messages(
                history_dicts,
                max_turns=MAX_HISTORY_TURNS,
                max_message_chars=self.settings.llm_max_history_message_chars,
            )
        )
        llm_messages.append({"role": "user", "content": raw_question})
        return llm_messages

    async def _run_prechecks_and_retrieve(
        self,
        session: AsyncSession,
        collection_id: UUID,
        raw_question: str,
        history_dicts: list[dict[str, str]],
        params: dict[str, Any],
    ) -> tuple[PromptGuardResult, QueryRewriteResult, list[RetrievedParent]]:
        guard_result, rewrite_result = await asyncio.gather(
            self.prompt_guard.check_prompt(raw_question),
            self.query_rewriter.rewrite_query(raw_question, history_dicts),
        )
        if not guard_result.is_safe:
            return guard_result, rewrite_result, []

        effective_query = rewrite_result.rewritten_query or raw_question.strip()
        parents = await self.retrieval_service.search(
            session,
            collection_id,
            effective_query,
            top_k=params["top_k"],
            dense_weight=params["dense_weight"],
            lexical_weight=params["lexical_weight"],
            use_reranker=params["use_reranker"],
        )
        return guard_result, rewrite_result, parents

    async def _run_pipeline(
        self,
        session: AsyncSession,
        *,
        collection: Collection,
        chat_session: ChatSession | None,
        raw_question: str,
        history_dicts: list[dict[str, str]],
        params: dict[str, Any],
        source: str,
        system_name: str,
        api_key: ApiKey | None = None,
        employee_id: str | None = None,
        branch: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Shared core RAG pipeline yielding structured events for both SSE and JSON callers."""
        started = time.perf_counter()
        model = str(params["model"])
        session_id = chat_session.id if chat_session is not None else None
        api_key_id = api_key.id if api_key is not None else None

        if api_key is not None:
            api_key.last_used_at = datetime.now(UTC)

        if chat_session is not None:
            session.add(ChatMessage(session_id=chat_session.id, role="user", content=raw_question))
            if chat_session.title == "New Chat":
                chat_session.title = raw_question.strip()[:60] or "New Chat"
            await session.commit()

        guard_result, rewrite_result, parents = await self._run_prechecks_and_retrieve(
            session, collection.id, raw_question, history_dicts, params
        )
        if not guard_result.is_safe:
            cleaned_q = raw_question.strip()
            refusal_text = format_guard_refusal(cleaned_q)
            latency_ms = int((time.perf_counter() - started) * 1000)
            msg_id_str = ""
            if chat_session is not None:
                assistant_msg = ChatMessage(
                    session_id=chat_session.id,
                    role="assistant",
                    content=refusal_text,
                    rewritten_query=cleaned_q,
                    citations_json=[],
                    latency_ms=latency_ms,
                )
                session.add(assistant_msg)
                await session.flush()
                msg_id_str = str(assistant_msg.id)
            session.add(
                self._build_usage_log(
                    source=source,
                    system_name=system_name,
                    collection_id=collection.id,
                    session_id=session_id,
                    api_key_id=api_key_id,
                    employee_id=employee_id,
                    branch=branch,
                    raw_question=raw_question,
                    normalized_question=cleaned_q,
                    model=model,
                    latency_ms=latency_ms,
                    ttft_ms=latency_ms,
                    rewrite_latency_ms=rewrite_result.latency_ms,
                    usage=None,
                    status="guard_blocked",
                    guard_blocked=True,
                    guard_categories=list(guard_result.categories),
                )
            )
            await session.commit()
            yield {
                "event": "meta",
                "data": {
                    "session_id": str(session_id) if session_id else None,
                    "model": model,
                    "rewritten_query": cleaned_q,
                    "was_rewritten": False,
                    "rewrite_latency_ms": rewrite_result.latency_ms,
                    "rewrite_fallback": False,
                    "guard_blocked": True,
                    "guard_categories": list(guard_result.categories),
                },
            }
            yield {"event": "citations", "data": {"citations": []}}
            yield {"event": "token", "data": {"delta": refusal_text}}
            yield {
                "event": "done",
                "data": {"message_id": msg_id_str, "latency_ms": latency_ms, "token_usage": None},
            }
            return

        effective_query = rewrite_result.rewritten_query or raw_question.strip()
        allow_general_chat = bool(params.get("allow_general_chat", True))
        if not parents and not allow_general_chat and self.settings.no_context_refusal_enabled:
            refusal_text = format_no_context_message(raw_question)
            latency_ms = int((time.perf_counter() - started) * 1000)
            msg_id_str = ""
            if chat_session is not None:
                assistant_msg = ChatMessage(
                    session_id=chat_session.id,
                    role="assistant",
                    content=refusal_text,
                    rewritten_query=effective_query,
                    citations_json=[],
                    latency_ms=latency_ms,
                )
                session.add(assistant_msg)
                await session.flush()
                msg_id_str = str(assistant_msg.id)
            session.add(
                self._build_usage_log(
                    source=source,
                    system_name=system_name,
                    collection_id=collection.id,
                    session_id=session_id,
                    api_key_id=api_key_id,
                    employee_id=employee_id,
                    branch=branch,
                    raw_question=raw_question,
                    normalized_question=effective_query,
                    model=model,
                    latency_ms=latency_ms,
                    ttft_ms=latency_ms,
                    rewrite_latency_ms=rewrite_result.latency_ms,
                    usage=None,
                    status="no_context",
                    no_context_refusal=True,
                )
            )
            await session.commit()
            yield {
                "event": "meta",
                "data": {
                    "session_id": str(session_id) if session_id else None,
                    "model": model,
                    "rewritten_query": effective_query,
                    "was_rewritten": rewrite_result.was_rewritten,
                    "rewrite_latency_ms": rewrite_result.latency_ms,
                    "rewrite_fallback": rewrite_result.fallback_used,
                    "no_context_refusal": True,
                },
            }
            yield {"event": "citations", "data": {"citations": []}}
            yield {"event": "token", "data": {"delta": refusal_text}}
            yield {
                "event": "done",
                "data": {"message_id": msg_id_str, "latency_ms": latency_ms, "token_usage": None},
            }
            return

        citations = build_citations(parents)
        citations_serialized = [c.model_dump(mode="json") for c in citations]

        yield {
            "event": "meta",
            "data": {
                "session_id": str(session_id) if session_id else None,
                "model": model,
                "rewritten_query": effective_query,
                "was_rewritten": rewrite_result.was_rewritten,
                "rewrite_latency_ms": rewrite_result.latency_ms,
                "rewrite_fallback": rewrite_result.fallback_used,
            },
        }
        yield {
            "event": "citations",
            "data": {"citations": citations_serialized},
            "items": citations,
        }

        llm_messages = self._build_llm_messages(
            parents,
            history_dicts,
            raw_question,
            allow_general_chat=allow_general_chat,
        )
        answer_parts: list[str] = []
        usage_data: dict[str, Any] | None = None
        ttft_ms: int | None = None

        try:
            async for chunk in self.llm_provider.stream_chat(
                llm_messages,
                model=model,
                temperature=params["temperature"],
                max_tokens=params["max_tokens"],
            ):
                if chunk.delta:
                    if ttft_ms is None:
                        ttft_ms = int((time.perf_counter() - started) * 1000)
                    answer_parts.append(chunk.delta)
                    yield {"event": "token", "data": {"delta": chunk.delta}}
                if chunk.usage:
                    usage_data = dict(chunk.usage)
        except Exception as exc:
            latency_ms = int((time.perf_counter() - started) * 1000)
            session.add(
                self._build_usage_log(
                    source=source,
                    system_name=system_name,
                    collection_id=collection.id,
                    session_id=session_id,
                    api_key_id=api_key_id,
                    employee_id=employee_id,
                    branch=branch,
                    raw_question=raw_question,
                    normalized_question=effective_query,
                    model=model,
                    latency_ms=latency_ms,
                    ttft_ms=ttft_ms,
                    rewrite_latency_ms=rewrite_result.latency_ms,
                    usage=usage_data,
                    status="error",
                    citations=citations,
                )
            )
            await session.commit()
            yield {"event": "error", "data": {"detail": str(exc)}, "exc": exc}
            return

        full_answer = "".join(answer_parts).strip()
        latency_ms = int((time.perf_counter() - started) * 1000)
        msg_id_str = ""
        if chat_session is not None:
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
            await session.flush()
            msg_id_str = str(assistant_msg.id)

        session.add(
            self._build_usage_log(
                source=source,
                system_name=system_name,
                collection_id=collection.id,
                session_id=session_id,
                api_key_id=api_key_id,
                employee_id=employee_id,
                branch=branch,
                raw_question=raw_question,
                normalized_question=effective_query,
                model=model,
                latency_ms=latency_ms,
                ttft_ms=ttft_ms,
                rewrite_latency_ms=rewrite_result.latency_ms,
                usage=usage_data,
                status="success",
                citations=citations,
            )
        )
        await session.commit()

        yield {
            "event": "done",
            "data": {
                "message_id": msg_id_str,
                "latency_ms": latency_ms,
                "ttft_ms": ttft_ms,
                "token_usage": usage_data,
            },
        }

    async def _stream_pipeline(
        self,
        session: AsyncSession,
        **kwargs: Any,
    ) -> AsyncIterator[str]:
        async for ev in self._run_pipeline(session, **kwargs):
            yield format_sse_event(ev["event"], ev["data"])

    async def resolve_external_session(
        self,
        session: AsyncSession,
        collection: Collection,
        session_id: UUID | None,
    ) -> ChatSession | None:
        """Load an external chat session and ensure it belongs to the target collection."""
        if session_id is None:
            return None
        chat_session = await session.get(ChatSession, session_id)
        if chat_session is None:
            raise NotFoundError(f"Chat session {session_id} not found.")
        if chat_session.collection_id != collection.id:
            raise ForbiddenError("Chat session does not belong to the target collection.")
        return chat_session

    async def _load_session_history(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
    ) -> list[dict[str, str]]:
        history_res = await session.execute(
            select(ChatMessage)
            .where(ChatMessage.session_id == chat_session_id)
            .order_by(ChatMessage.created_at.desc())
            .limit(MAX_HISTORY_TURNS * 2)
        )
        history_rows = list(reversed(history_res.scalars().all()))
        return [{"role": m.role, "content": m.content} for m in history_rows]

    async def stream_answer(
        self,
        session: AsyncSession,
        chat_session_id: UUID,
        request: ChatStreamRequest,
    ) -> AsyncIterator[str]:
        """Execute Web UI RAG pipeline and yield SSE frames."""
        chat_session = await session.get(ChatSession, chat_session_id)
        if chat_session is None:
            raise NotFoundError(f"Chat session {chat_session_id} not found.")
        collection = await session.get(Collection, chat_session.collection_id)
        if collection is None:
            raise NotFoundError(f"Collection {chat_session.collection_id} not found.")

        params = self._resolve_params(
            collection,
            model=request.model,
            session_model=chat_session.model,
            temperature=request.temperature,
            max_tokens=request.max_tokens,
            top_k=request.top_k,
            dense_weight=request.dense_weight,
            lexical_weight=request.lexical_weight,
            use_reranker=request.use_reranker,
        )
        history_dicts = await self._load_session_history(session, chat_session.id)

        async for frame in self._stream_pipeline(
            session,
            collection=collection,
            chat_session=chat_session,
            raw_question=request.question,
            history_dicts=history_dicts,
            params=params,
            source="web_ui",
            system_name="Web UI",
        ):
            yield frame

    async def _prepare_external_context(
        self,
        session: AsyncSession,
        collection: Collection,
        request: ExternalQueryRequest,
    ) -> tuple[ChatSession | None, list[dict[str, str]], dict[str, Any]]:
        chat_session = await self.resolve_external_session(
            session, collection, request.session_id
        )
        if chat_session is not None:
            history_dicts = await self._load_session_history(session, chat_session.id)
        else:
            history_dicts = [
                {"role": h.role, "content": h.content} for h in request.history
            ]
        params = self._resolve_params(
            collection,
            model=request.model,
            session_model=chat_session.model if chat_session else None,
            temperature=request.temperature,
            max_tokens=request.max_tokens,
            top_k=request.top_k,
            dense_weight=request.dense_weight,
            lexical_weight=request.lexical_weight,
            use_reranker=request.use_reranker,
        )
        return chat_session, history_dicts, params

    async def stream_external_query(
        self,
        session: AsyncSession,
        *,
        api_key: ApiKey,
        collection: Collection,
        request: ExternalQueryRequest,
        employee_id: str,
        branch: str,
    ) -> AsyncIterator[str]:
        """Execute External API RAG pipeline and yield SSE frames."""
        chat_session, history_dicts, params = await self._prepare_external_context(
            session, collection, request
        )
        async for frame in self._stream_pipeline(
            session,
            collection=collection,
            chat_session=chat_session,
            raw_question=request.question,
            history_dicts=history_dicts,
            params=params,
            source="external_api",
            system_name=api_key.system_name,
            api_key=api_key,
            employee_id=employee_id,
            branch=branch,
        ):
            yield frame

    async def execute_external_query(
        self,
        session: AsyncSession,
        *,
        api_key: ApiKey,
        collection: Collection,
        request: ExternalQueryRequest,
        employee_id: str,
        branch: str,
    ) -> ExternalQueryResponse:
        """Execute External API RAG pipeline and return complete JSON response."""
        chat_session, history_dicts, params = await self._prepare_external_context(
            session, collection, request
        )
        meta: dict[str, Any] = {}
        citations: list[CitationItem] = []
        answer_parts: list[str] = []
        done: dict[str, Any] = {}

        async for ev in self._run_pipeline(
            session,
            collection=collection,
            chat_session=chat_session,
            raw_question=request.question,
            history_dicts=history_dicts,
            params=params,
            source="external_api",
            system_name=api_key.system_name,
            api_key=api_key,
            employee_id=employee_id,
            branch=branch,
        ):
            event_name = ev["event"]
            if event_name == "meta":
                meta = ev["data"]
            elif event_name == "citations":
                citations = ev.get("items", [])
            elif event_name == "token":
                answer_parts.append(str(ev["data"].get("delta") or ""))
            elif event_name == "done":
                done = ev["data"]
            elif event_name == "error":
                raise ev["exc"]

        return ExternalQueryResponse(
            answer="".join(answer_parts).strip(),
            rewritten_query=str(meta.get("rewritten_query") or request.question.strip()),
            citations=citations,
            guard_blocked=bool(meta.get("guard_blocked", False)),
            guard_categories=list(meta.get("guard_categories") or []),
            no_context_refusal=bool(meta.get("no_context_refusal", False)),
            model=str(meta.get("model") or params["model"]),
            latency_ms=int(done.get("latency_ms") or 0),
            rewrite_latency_ms=int(meta.get("rewrite_latency_ms") or 0),
            token_usage=done.get("token_usage"),
            session_id=chat_session.id if chat_session is not None else None,
            employee_id=employee_id,
            branch=branch,
            system_name=api_key.system_name,
        )
