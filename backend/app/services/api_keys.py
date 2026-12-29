"""API Key generation, hashing, CRUD, verification, and collection scoping."""

import hashlib
import secrets
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ForbiddenError, NotFoundError, UnauthorizedError
from app.models import ApiKey, QueryUsageLog
from app.schemas.api_key import (
    ApiKeyCreate,
    ApiKeyCreatedResponse,
    ApiKeyResponse,
    ApiKeyUpdate,
)

API_TOKEN_PREFIX = "rag_sk_"
_TOKEN_RANDOM_BYTES = 32
_DISPLAY_PREFIX_LEN = 14


def hash_api_token(raw_token: str) -> str:
    """Return SHA-256 hex digest for a raw API token."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_api_token() -> tuple[str, str, str]:
    """Generate (raw_token, masked_prefix, sha256_hash)."""
    secret_part = secrets.token_urlsafe(_TOKEN_RANDOM_BYTES)
    raw_token = f"{API_TOKEN_PREFIX}{secret_part}"
    prefix = raw_token[:_DISPLAY_PREFIX_LEN]
    return raw_token, prefix, hash_api_token(raw_token)


def build_env_snippet(
    base_url: str,
    raw_token: str,
    default_slug: str = "general",
) -> str:
    """Return ready-to-paste .env block for external systems."""
    clean_base = base_url.strip().rstrip("/") or "http://localhost:8000"
    return (
        f"RAG_API_BASE_URL={clean_base}/api/v1/external\n"
        f"RAG_API_TOKEN={raw_token}\n"
        f"RAG_COLLECTION_SLUG={default_slug}"
    )


def build_curl_snippet(
    base_url: str,
    raw_token: str,
    default_slug: str = "general",
) -> str:
    """Return copy-ready curl example demonstrating mandatory employee_id and branch."""
    clean_base = base_url.strip().rstrip("/") or "http://localhost:8000"
    return (
        f"curl -X POST \"{clean_base}/api/v1/external/query\" \\\n"
        f"  -H \"Authorization: Bearer {raw_token}\" \\\n"
        f"  -H \"Content-Type: application/json\" \\\n"
        f"  -d '{{"
        f"\"collection_slug\": \"{default_slug}\", "
        f"\"employee_id\": \"EMP001\", "
        f"\"branch\": \"BKK-HQ\", "
        f"\"question\": \"นโยบายการลาป่วยคืออะไร\"}}'"
    )


def _to_response(
    item: ApiKey,
    *,
    request_count: int = 0,
    total_tokens: int = 0,
) -> ApiKeyResponse:
    return ApiKeyResponse(
        id=item.id,
        name=item.name,
        system_name=item.system_name,
        description=item.description,
        token_prefix=item.token_prefix,
        allowed_collection_ids=item.allowed_collection_ids,
        is_active=item.is_active,
        expires_at=item.expires_at,
        last_used_at=item.last_used_at,
        request_count=request_count,
        total_tokens=total_tokens,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _normalize_collection_ids(ids: list[UUID] | None) -> list[str] | None:
    if ids is None:
        return None
    unique: list[str] = []
    for cid in ids:
        s = str(cid)
        if s not in unique:
            unique.append(s)
    return unique


class ApiKeyService:
    """Manages lifecycle, authentication, and authorization for external API tokens."""

    async def list_keys(self, session: AsyncSession) -> list[ApiKeyResponse]:
        """List all API keys enriched with aggregate request and token totals."""
        keys_res = await session.execute(select(ApiKey).order_by(ApiKey.created_at.desc()))
        keys = list(keys_res.scalars().all())
        if not keys:
            return []

        stats_res = await session.execute(
            select(
                QueryUsageLog.api_key_id,
                func.count(QueryUsageLog.id).label("req_count"),
                func.coalesce(func.sum(QueryUsageLog.total_tokens), 0).label("tok_sum"),
            )
            .where(QueryUsageLog.api_key_id.is_not(None))
            .group_by(QueryUsageLog.api_key_id)
        )
        stats_map: dict[UUID, tuple[int, int]] = {
            row[0]: (int(row[1] or 0), int(row[2] or 0))
            for row in stats_res.all()
            if row[0] is not None
        }
        return [
            _to_response(
                k,
                request_count=stats_map.get(k.id, (0, 0))[0],
                total_tokens=stats_map.get(k.id, (0, 0))[1],
            )
            for k in keys
        ]

    async def create_key(
        self,
        session: AsyncSession,
        payload: ApiKeyCreate,
        *,
        public_base_url: str,
        default_slug: str = "general",
    ) -> ApiKeyCreatedResponse:
        """Create a new hashed API key and return plaintext token once."""
        raw_token, prefix, token_hash = generate_api_token()
        allowed_ids = _normalize_collection_ids(payload.allowed_collection_ids)
        expires_at = payload.expires_at
        if expires_at is not None and expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)

        api_key = ApiKey(
            name=payload.name.strip(),
            system_name=payload.system_name.strip(),
            description=payload.description.strip() if payload.description else None,
            token_prefix=prefix,
            token_hash=token_hash,
            allowed_collection_ids=allowed_ids,
            is_active=True,
            expires_at=expires_at,
        )
        session.add(api_key)
        await session.commit()
        await session.refresh(api_key)

        return ApiKeyCreatedResponse(
            **_to_response(api_key).model_dump(),
            token=raw_token,
            env_snippet=build_env_snippet(public_base_url, raw_token, default_slug),
            curl_snippet=build_curl_snippet(public_base_url, raw_token, default_slug),
        )

    async def update_key(
        self,
        session: AsyncSession,
        key_id: UUID,
        payload: ApiKeyUpdate,
    ) -> ApiKeyResponse:
        """Update API key metadata, status, expiration, or collection scope."""
        api_key = await session.get(ApiKey, key_id)
        if api_key is None:
            raise NotFoundError(f"API key {key_id} not found.")

        if payload.name is not None:
            api_key.name = payload.name.strip()
        if payload.system_name is not None:
            api_key.system_name = payload.system_name.strip()
        if payload.description is not None:
            api_key.description = payload.description.strip() or None
        if payload.is_active is not None:
            api_key.is_active = payload.is_active
        if payload.clear_allowed_collections:
            api_key.allowed_collection_ids = None
        elif payload.allowed_collection_ids is not None:
            api_key.allowed_collection_ids = _normalize_collection_ids(
                payload.allowed_collection_ids
            )
        if payload.clear_expires_at:
            api_key.expires_at = None
        elif payload.expires_at is not None:
            exp = payload.expires_at
            api_key.expires_at = exp if exp.tzinfo is not None else exp.replace(tzinfo=UTC)

        await session.commit()
        await session.refresh(api_key)
        stats_res = await session.execute(
            select(
                func.count(QueryUsageLog.id),
                func.coalesce(func.sum(QueryUsageLog.total_tokens), 0),
            ).where(QueryUsageLog.api_key_id == api_key.id)
        )
        row = stats_res.one()
        return _to_response(
            api_key,
            request_count=int(row[0] or 0),
            total_tokens=int(row[1] or 0),
        )

    async def delete_key(self, session: AsyncSession, key_id: UUID) -> None:
        """Delete an API key (historical usage logs remain via ON DELETE SET NULL)."""
        api_key = await session.get(ApiKey, key_id)
        if api_key is None:
            raise NotFoundError(f"API key {key_id} not found.")
        await session.delete(api_key)
        await session.commit()

    async def verify_token(self, session: AsyncSession, raw_token: str) -> ApiKey:
        """Validate a bearer token against stored SHA-256 hash, active flag, and expiry."""
        cleaned = raw_token.strip()
        if not cleaned:
            raise UnauthorizedError("Missing API token.")

        digest = hash_api_token(cleaned)
        api_key = await session.scalar(select(ApiKey).where(ApiKey.token_hash == digest))
        if api_key is None:
            raise UnauthorizedError("Invalid API token.")
        if not api_key.is_active:
            raise UnauthorizedError("API token has been disabled.")
        if api_key.expires_at is not None:
            exp = (
                api_key.expires_at
                if api_key.expires_at.tzinfo is not None
                else api_key.expires_at.replace(tzinfo=UTC)
            )
            if exp <= datetime.now(UTC):
                raise UnauthorizedError("API token has expired.")
        return api_key

    def check_collection_access(self, api_key: ApiKey, collection_id: UUID) -> None:
        """Ensure an API key is permitted to access the requested collection."""
        allowed = api_key.allowed_collection_ids
        if allowed is None:
            return
        if str(collection_id) not in allowed:
            raise ForbiddenError("This API token is not permitted to access this collection.")
