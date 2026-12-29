"""Collection management REST endpoints."""

import re
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_principal, get_db, get_storage, require_permission
from app.core.config import DEFAULT_TENANT_ID
from app.core.exceptions import ConflictError, NotFoundError
from app.core.storage import LocalStorageService
from app.models import Collection, Document
from app.schemas.collection import (
    CollectionCreate,
    CollectionResponse,
    CollectionSettings,
    CollectionUpdate,
)

router = APIRouter(prefix="/collections", tags=["Collections"])

_SLUG_CLEAN_RE = re.compile(r"[^a-z0-9-]+")


def _slugify(name: str) -> str:
    base = _SLUG_CLEAN_RE.sub("-", name.strip().lower()).strip("-")
    return base[:90] or "collection"


def _to_response(col: Collection, doc_count: int = 0) -> CollectionResponse:
    return CollectionResponse(
        id=col.id,
        tenant_id=col.tenant_id,
        slug=col.slug,
        name=col.name,
        description=col.description,
        settings=CollectionSettings.model_validate(col.settings_json or {}),
        document_count=doc_count,
        created_at=col.created_at,
        updated_at=col.updated_at,
    )


@router.get(
    "",
    response_model=list[CollectionResponse],
    dependencies=[Depends(get_current_principal)],
)
async def list_collections(session: AsyncSession = Depends(get_db)) -> list[CollectionResponse]:
    """Return all collections along with document counts."""
    stmt = (
        select(Collection, func.count(Document.id).label("doc_count"))
        .outerjoin(Document, Document.collection_id == Collection.id)
        .group_by(Collection.id)
        .order_by(Collection.created_at.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [_to_response(col, int(doc_count)) for col, doc_count in rows]


@router.post(
    "",
    response_model=CollectionResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_permission("kb:manage"))],
)
async def create_collection(
    payload: CollectionCreate,
    session: AsyncSession = Depends(get_db),
) -> CollectionResponse:
    """Create a new isolated Knowledge Base collection."""
    slug = _slugify(payload.slug or payload.name)
    existing = await session.scalar(select(Collection).where(Collection.slug == slug))
    if existing is not None:
        raise ConflictError(f"Collection slug '{slug}' already exists.")

    col = Collection(
        tenant_id=DEFAULT_TENANT_ID,
        slug=slug,
        name=payload.name.strip(),
        description=payload.description,
        settings_json=payload.settings.model_dump(mode="json"),
    )
    session.add(col)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise ConflictError(f"Collection slug '{slug}' already exists.") from exc
    await session.refresh(col)
    return _to_response(col, 0)


@router.get(
    "/{collection_id}",
    response_model=CollectionResponse,
    dependencies=[Depends(get_current_principal)],
)
async def get_collection(
    collection_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> CollectionResponse:
    """Fetch a single collection with document count."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")
    doc_count = await session.scalar(
        select(func.count(Document.id)).where(Document.collection_id == collection_id)
    )
    return _to_response(col, int(doc_count or 0))


@router.patch(
    "/{collection_id}",
    response_model=CollectionResponse,
    dependencies=[Depends(require_permission("kb:manage", "settings:manage"))],
)
async def update_collection(
    collection_id: UUID,
    payload: CollectionUpdate,
    session: AsyncSession = Depends(get_db),
) -> CollectionResponse:
    """Update collection metadata or RAG settings."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")

    if payload.name is not None:
        col.name = payload.name.strip()
    if payload.description is not None:
        col.description = payload.description
    if payload.settings is not None:
        col.settings_json = payload.settings.model_dump(mode="json")

    await session.commit()
    await session.refresh(col)
    doc_count = await session.scalar(
        select(func.count(Document.id)).where(Document.collection_id == collection_id)
    )
    return _to_response(col, int(doc_count or 0))


@router.delete(
    "/{collection_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_permission("kb:manage"))],
)
async def delete_collection(
    collection_id: UUID,
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
) -> None:
    """Delete a collection, cascading all DB rows and Local Disk files."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")
    if col.slug == "general":
        raise ConflictError("The default 'General' collection cannot be deleted.")

    await session.delete(col)
    await session.commit()
    storage.delete_collection_dir(collection_id)
