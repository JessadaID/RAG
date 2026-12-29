"""API Key Management endpoints for generating and revoking external integration tokens."""

from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_api_key_service, get_db, get_effective_settings
from app.core.config import Settings
from app.models import Collection
from app.schemas.api_key import (
    ApiKeyCreate,
    ApiKeyCreatedResponse,
    ApiKeyResponse,
    ApiKeyUpdate,
)
from app.services.api_keys import ApiKeyService

router = APIRouter(prefix="/api-keys", tags=["API Keys"])


@router.get("", response_model=list[ApiKeyResponse])
async def list_api_keys(
    session: AsyncSession = Depends(get_db),
    service: ApiKeyService = Depends(get_api_key_service),
) -> list[ApiKeyResponse]:
    """List all masked API tokens with usage statistics."""
    return await service.list_keys(session)


@router.post("", response_model=ApiKeyCreatedResponse, status_code=status.HTTP_201_CREATED)
async def create_api_key(
    payload: ApiKeyCreate,
    session: AsyncSession = Depends(get_db),
    service: ApiKeyService = Depends(get_api_key_service),
    settings: Settings = Depends(get_effective_settings),
) -> ApiKeyCreatedResponse:
    """Create a new API token and return plaintext secret + .env/curl snippets once."""
    default_slug = "general"
    if payload.allowed_collection_ids:
        first_col = await session.get(Collection, payload.allowed_collection_ids[0])
        if first_col is not None:
            default_slug = first_col.slug
    else:
        first_slug = await session.scalar(
            select(Collection.slug).order_by(Collection.created_at.asc()).limit(1)
        )
        if first_slug:
            default_slug = str(first_slug)

    return await service.create_key(
        session,
        payload,
        public_base_url=settings.external_api_public_base_url,
        default_slug=default_slug,
    )


@router.patch("/{key_id}", response_model=ApiKeyResponse)
async def update_api_key(
    key_id: UUID,
    payload: ApiKeyUpdate,
    session: AsyncSession = Depends(get_db),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiKeyResponse:
    """Update API token metadata, active toggle, expiration, or collection scope."""
    return await service.update_key(session, key_id, payload)


@router.delete("/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_api_key(
    key_id: UUID,
    session: AsyncSession = Depends(get_db),
    service: ApiKeyService = Depends(get_api_key_service),
) -> None:
    """Revoke and delete an API token while preserving historical usage logs."""
    await service.delete_key(session, key_id)
