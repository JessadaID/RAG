"""External Integration RAG API protected by Bearer API tokens + employee_id & branch."""

from uuid import UUID

from fastapi import APIRouter, Depends, Header
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_api_key_service, get_chat_service, get_db
from app.core.exceptions import NotFoundError, UnauthorizedError, ValidationError
from app.models import ApiKey, Collection, Document
from app.schemas.api_key import ExternalQueryRequest, ExternalQueryResponse
from app.schemas.collection import CollectionResponse, CollectionSettings
from app.services.api_keys import ApiKeyService
from app.services.chat import ChatService

router = APIRouter(prefix="/external", tags=["External API"])


def _extract_raw_token(
    authorization: str | None,
    x_api_key: str | None,
) -> str:
    if authorization and authorization.strip().lower().startswith("bearer "):
        return authorization.strip()[7:].strip()
    if x_api_key and x_api_key.strip():
        return x_api_key.strip()
    raise UnauthorizedError("Missing API token. Provide Authorization: Bearer <token> header.")


async def require_api_key(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    session: AsyncSession = Depends(get_db),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiKey:
    """FastAPI dependency authenticating an external API token."""
    raw_token = _extract_raw_token(authorization, x_api_key)
    return await service.verify_token(session, raw_token)


def resolve_employee_and_branch(
    payload: ExternalQueryRequest,
    x_employee_id: str | None,
    x_branch: str | None,
) -> tuple[str, str]:
    """Validate mandatory employee_id and branch from body or HTTP headers."""
    employee_id = (payload.employee_id or x_employee_id or "").strip()
    branch = (payload.branch or x_branch or "").strip()
    missing: list[str] = []
    if not employee_id:
        missing.append("employee_id")
    if not branch:
        missing.append("branch")
    if missing:
        joined = ", ".join(missing)
        raise ValidationError(
            f"Missing required field(s): {joined}. "
            "Provide them in JSON body or X-Employee-Id / X-Branch headers."
        )
    return employee_id, branch


async def resolve_target_collection(
    session: AsyncSession,
    api_key: ApiKey,
    service: ApiKeyService,
    *,
    collection_id: UUID | None,
    collection_slug: str | None,
) -> Collection:
    """Resolve target collection for an external request and enforce token permissions."""
    col: Collection | None = None
    if collection_id is not None:
        col = await session.get(Collection, collection_id)
    elif collection_slug and collection_slug.strip():
        slug = collection_slug.strip().lower()
        col = await session.scalar(select(Collection).where(Collection.slug == slug))
    elif api_key.allowed_collection_ids:
        first_id = UUID(api_key.allowed_collection_ids[0])
        col = await session.get(Collection, first_id)
    else:
        col = await session.scalar(
            select(Collection).order_by(Collection.created_at.asc()).limit(1)
        )

    if col is None:
        raise NotFoundError("Target collection not found.")

    service.check_collection_access(api_key, col.id)
    return col


@router.get("/collections", response_model=list[CollectionResponse])
async def list_external_collections(
    api_key: ApiKey = Depends(require_api_key),
    session: AsyncSession = Depends(get_db),
) -> list[CollectionResponse]:
    """List collections accessible to the authenticated API token."""
    stmt = (
        select(Collection, func.count(Document.id).label("doc_count"))
        .outerjoin(Document, Document.collection_id == Collection.id)
        .group_by(Collection.id)
        .order_by(Collection.created_at.asc())
    )
    rows = (await session.execute(stmt)).all()
    allowed = api_key.allowed_collection_ids
    results: list[CollectionResponse] = []
    for col, doc_count in rows:
        if allowed is not None and str(col.id) not in allowed:
            continue
        results.append(
            CollectionResponse(
                id=col.id,
                tenant_id=col.tenant_id,
                slug=col.slug,
                name=col.name,
                description=col.description,
                settings=CollectionSettings.model_validate(col.settings_json or {}),
                document_count=int(doc_count),
                created_at=col.created_at,
                updated_at=col.updated_at,
            )
        )
    return results


@router.post("/query", response_model=ExternalQueryResponse)
async def external_query(
    payload: ExternalQueryRequest,
    x_employee_id: str | None = Header(default=None, alias="X-Employee-Id"),
    x_branch: str | None = Header(default=None, alias="X-Branch"),
    api_key: ApiKey = Depends(require_api_key),
    session: AsyncSession = Depends(get_db),
    key_service: ApiKeyService = Depends(get_api_key_service),
    chat_service: ChatService = Depends(get_chat_service),
) -> ExternalQueryResponse:
    """Execute non-streaming RAG query and return JSON with answer, citations, and usage."""
    employee_id, branch = resolve_employee_and_branch(payload, x_employee_id, x_branch)
    collection = await resolve_target_collection(
        session,
        api_key,
        key_service,
        collection_id=payload.collection_id,
        collection_slug=payload.collection_slug,
    )
    return await chat_service.execute_external_query(
        session,
        api_key=api_key,
        collection=collection,
        request=payload,
        employee_id=employee_id,
        branch=branch,
    )


@router.post("/query/stream")
async def external_query_stream(
    payload: ExternalQueryRequest,
    x_employee_id: str | None = Header(default=None, alias="X-Employee-Id"),
    x_branch: str | None = Header(default=None, alias="X-Branch"),
    api_key: ApiKey = Depends(require_api_key),
    session: AsyncSession = Depends(get_db),
    key_service: ApiKeyService = Depends(get_api_key_service),
    chat_service: ChatService = Depends(get_chat_service),
) -> StreamingResponse:
    """Execute RAG query and stream Server-Sent Events to external caller."""
    employee_id, branch = resolve_employee_and_branch(payload, x_employee_id, x_branch)
    collection = await resolve_target_collection(
        session,
        api_key,
        key_service,
        collection_id=payload.collection_id,
        collection_slug=payload.collection_slug,
    )
    # Validate session existence and collection ownership before sending SSE headers.
    await chat_service.resolve_external_session(session, collection, payload.session_id)
    return StreamingResponse(
        chat_service.stream_external_query(
            session,
            api_key=api_key,
            collection=collection,
            request=payload,
            employee_id=employee_id,
            branch=branch,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
