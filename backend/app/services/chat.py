"""Multi-turn RAG chat orchestration with parallel Prompt Guard, LLM Query Rewriter, and SSE."""

import asyncio
import json
import logging
import re
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import httpx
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
from app.core.exceptions import NotFoundError, ToolUseFailedError
from app.models import ChatMessage, ChatSession, Collection
from app.providers.base import (
    LLMProvider,
    LLMToolCall,
    PromptGuardProvider,
    PromptGuardResult,
    QueryRewriterProvider,
)
from app.providers.prompt_guard import DisabledPromptGuard
from app.providers.query_rewriter import DisabledQueryRewriter
from app.schemas.chat import ChatStreamRequest, CitationItem, ToolCallTraceItem
from app.services.retrieval import RetrievalService, RetrievedParent
from app.tools import ToolContext, ToolExecutor, ToolRegistry

logger = logging.getLogger(__name__)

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

RAG_SYSTEM_PROMPT = """You are an accurate, helpful Thai/English Knowledge Base assistant.
Answer the user's question strictly based on the numbered Context Sources below.
Rules:
1. Cite supporting sources inline using [1], [2], etc. matching the source numbers.
2. Preserve numerical figures, table relationships, and LaTeX formulas ($$...$$) accurately.
3. If the context lacks enough information to answer, state what is missing without inventing facts.
4. Reply in the same language as the user's question (Thai if asked in Thai).
5. Resolve pronouns and follow-up references using the conversation history,
   while grounding all factual claims strictly in the Context Sources."""

TOOL_USE_SYSTEM_INSTRUCTIONS = """
Tool Calling Rules:
6. You have access to read-only check tools for live or external information.
   Use them via native tool calling whenever the user asks for real-time checks
   or data not available in the static Context Sources.
7. Never fabricate tool outputs or output custom XML/function tags in text.
8. When combining document facts and tool results, cite document sources with [1], [2]
   and clearly present the live check result from the tool."""


def _safe_preview_args(raw: str) -> dict[str, Any]:
    """Parse tool argument JSON string safely for SSE preview without crashing."""
    stripped = raw.strip()
    if not stripped:
        return {}
    try:
        parsed = json.loads(stripped)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    return {"_raw": raw[:300]}


def _merge_usage(acc: dict[str, Any] | None, incoming: dict[str, Any]) -> dict[str, Any]:
    """Aggregate integer token counts across multi-step tool loop iterations."""
    if acc is None:
        return dict(incoming)
    merged = dict(acc)
    for key, val in incoming.items():
        if isinstance(val, int) and isinstance(merged.get(key), int):
            merged[key] = merged[key] + val
        else:
            merged[key] = val
    return merged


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
    """Handles multi-turn RAG conversations, query rewriting, citations, and SSE streaming."""

    def __init__(
        self,
        settings: Settings,
        llm_provider: LLMProvider,
        retrieval_service: RetrievalService,
        prompt_guard: PromptGuardProvider | None = None,
        query_rewriter: QueryRewriterProvider | None = None,
        tool_registry: ToolRegistry | None = None,
        tool_executor: ToolExecutor | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self.llm_provider = llm_provider
        self.retrieval_service = retrieval_service
        self.prompt_guard = prompt_guard or DisabledPromptGuard()
        self.query_rewriter = query_rewriter or DisabledQueryRewriter()
        self.tool_registry = tool_registry
        if tool_executor is not None:
            self.tool_executor: ToolExecutor | None = tool_executor
        elif tool_registry is not None:
            self.tool_executor = ToolExecutor(
                registry=tool_registry,
                timeout_seconds=settings.tools_timeout_seconds,
                max_output_chars=settings.tools_max_output_chars,
            )
        else:
            self.tool_executor = None
        self.http_client = http_client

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
            tool_calls_json=[],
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

        use_tools = (
            request.use_tools
            if request.use_tools is not None
            else bool(col_cfg.get("use_tools", False))
        )
        enabled_tool_names = col_cfg.get("enabled_tools")
        active_tools = (
            self.tool_registry.resolve_tools(enabled_tool_names)
            if (self.settings.tools_enabled and use_tools and self.tool_registry is not None)
            else []
        )
        openai_tools = (
            self.tool_registry.to_openai_tools(active_tools)
            if (active_tools and self.tool_registry is not None)
            else None
        )
        allowed_tool_names = {t.name for t in active_tools}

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

        # Run Prompt Guard and Query Rewriter in parallel to minimize TTFB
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
        prompt_header = (
            f"{RAG_SYSTEM_PROMPT}{TOOL_USE_SYSTEM_INSTRUCTIONS}"
            if openai_tools
            else RAG_SYSTEM_PROMPT
        )
        system_prompt = f"{prompt_header}\n\nContext Sources:\n{context_block}"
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
        tool_traces: list[dict[str, Any]] = []
        max_iterations = self.settings.tools_max_iterations if openai_tools else 0
        tool_ctx = ToolContext(
            db_session=session,
            collection_id=collection.id,
            chat_session_id=chat_session.id,
            settings=self.settings,
            http_client=self.http_client,
        )

        try:
            for iteration in range(max_iterations + 1):
                round_tools = (
                    openai_tools if (openai_tools and iteration < max_iterations) else None
                )
                round_text_parts: list[str] = []
                round_tool_calls: list[LLMToolCall] = []

                stream_iter = (
                    self.llm_provider.stream_chat(
                        llm_messages,
                        model=model,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        tools=round_tools,
                        tool_choice="auto",
                    )
                    if round_tools
                    else self.llm_provider.stream_chat(
                        llm_messages,
                        model=model,
                        temperature=temperature,
                        max_tokens=max_tokens,
                    )
                )

                try:
                    async for chunk in stream_iter:
                        if chunk.delta:
                            round_text_parts.append(chunk.delta)
                            answer_parts.append(chunk.delta)
                            yield format_sse_event("token", {"delta": chunk.delta})
                        if chunk.tool_calls:
                            round_tool_calls.extend(chunk.tool_calls)
                        if chunk.usage:
                            usage_data = _merge_usage(usage_data, chunk.usage)
                except ToolUseFailedError as exc:
                    if round_tools and not round_text_parts:
                        logger.warning(
                            "Groq tool_use_failed on iteration %d; falling back to pure RAG: %s",
                            iteration,
                            exc.message,
                        )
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
                                usage_data = _merge_usage(usage_data, chunk.usage)
                        break
                    raise

                if round_tool_calls and self.tool_executor is not None:
                    llm_messages.append(
                        {
                            "role": "assistant",
                            "content": "".join(round_text_parts) or None,
                            "tool_calls": [
                                {
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {"name": tc.name, "arguments": tc.arguments},
                                }
                                for tc in round_tool_calls
                            ],
                        }
                    )
                    for tc in round_tool_calls:
                        yield format_sse_event(
                            "tool_call",
                            {
                                "tool_call_id": tc.id,
                                "name": tc.name,
                                "arguments": _safe_preview_args(tc.arguments),
                                "status": "running",
                                "output": "",
                                "error": None,
                                "duration_ms": None,
                            },
                        )

                    results = await self.tool_executor.execute_many(
                        round_tool_calls,
                        allowed_tool_names,
                        tool_ctx,
                    )
                    for res in results:
                        trace_item = ToolCallTraceItem(
                            tool_call_id=res.tool_call_id,
                            name=res.name,
                            arguments=res.arguments,
                            status=res.status,
                            output=res.output,
                            error=res.error,
                            duration_ms=res.duration_ms,
                        ).model_dump(mode="json")
                        tool_traces.append(trace_item)
                        yield format_sse_event("tool_result", trace_item)
                        llm_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": res.tool_call_id,
                                "name": res.name,
                                "content": res.output,
                            }
                        )
                    continue

                break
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
            tool_calls_json=tool_traces,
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
                "tool_calls_count": len(tool_traces),
            },
        )
