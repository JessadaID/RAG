"""Chat session management and SSE streaming endpoints."""

from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_chat_service, get_db
from app.core.config import Settings
from app.core.exceptions import NotFoundError
from app.models import ChatMessage, ChatSession, Collection
from app.schemas.chat import (
    ChatMessageResponse,
    ChatSessionCreate,
    ChatSessionDetailResponse,
    ChatSessionResponse,
    ChatStreamRequest,
    CitationItem,
    ToolCallTraceItem,
)
from app.services.chat import ChatService

router = APIRouter(tags=["Chat"])


def _to_session_response(item: ChatSession) -> ChatSessionResponse:
    return ChatSessionResponse(
        id=item.id,
        collection_id=item.collection_id,
        title=item.title,
        model=item.model,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _to_message_response(msg: ChatMessage) -> ChatMessageResponse:
    citations = [CitationItem.model_validate(c) for c in (msg.citations_json or [])]
    tool_calls = [
        ToolCallTraceItem.model_validate(t) for t in (getattr(msg, "tool_calls_json", None) or [])
    ]
    return ChatMessageResponse(
        id=msg.id,
        session_id=msg.session_id,
        role=msg.role,
        content=msg.content,
        rewritten_query=msg.rewritten_query,
        citations=citations,
        tool_calls=tool_calls,
        latency_ms=msg.latency_ms,
        token_usage=msg.token_usage_json,
        created_at=msg.created_at,
    )


@router.get("/collections/{collection_id}/sessions", response_model=list[ChatSessionResponse])
async def list_sessions(
    collection_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> list[ChatSessionResponse]:
    """List chat sessions for a collection."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")
    result = await session.execute(
        select(ChatSession)
        .where(ChatSession.collection_id == collection_id)
        .order_by(ChatSession.updated_at.desc())
    )
    return [_to_session_response(s) for s in result.scalars().all()]


@router.post(
    "/collections/{collection_id}/sessions",
    response_model=ChatSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_session(
    collection_id: UUID,
    payload: ChatSessionCreate,
    session: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> ChatSessionResponse:
    """Create a new chat session scoped to a collection."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")

    default_model = (
        payload.model
        or (col.settings_json or {}).get("groq_model")
        or settings.effective_llm_model
    )
    chat_session = ChatSession(
        collection_id=collection_id,
        title=payload.title.strip(),
        model=str(default_model),
    )
    session.add(chat_session)
    await session.commit()
    await session.refresh(chat_session)
    return _to_session_response(chat_session)


@router.get("/sessions/{session_id}", response_model=ChatSessionDetailResponse)
async def get_session_detail(
    session_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> ChatSessionDetailResponse:
    """Retrieve a chat session with full ordered message history."""
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise NotFoundError(f"Chat session {session_id} not found.")
    result = await session.execute(
        select(ChatMessage)
        .where(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.created_at.asc())
    )
    messages = [_to_message_response(m) for m in result.scalars().all()]
    return ChatSessionDetailResponse(
        id=chat_session.id,
        collection_id=chat_session.collection_id,
        title=chat_session.title,
        model=chat_session.model,
        created_at=chat_session.created_at,
        updated_at=chat_session.updated_at,
        messages=messages,
    )


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> None:
    """Delete a chat session and its messages."""
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise NotFoundError(f"Chat session {session_id} not found.")
    await session.delete(chat_session)
    await session.commit()


@router.post("/sessions/{session_id}/messages/stream")
async def stream_chat_message(
    session_id: UUID,
    payload: ChatStreamRequest,
    session: AsyncSession = Depends(get_db),
    chat_service: ChatService = Depends(get_chat_service),
) -> StreamingResponse:
    """Stream RAG answer and citations over Server-Sent Events."""
    # Verify session existence eagerly so 404 returns cleanly before starting SSE stream
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise NotFoundError(f"Chat session {session_id} not found.")

    return StreamingResponse(
        chat_service.stream_answer(session, session_id, payload),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
