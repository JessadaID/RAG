"""Runtime settings override resolver (DB Override > .env > Code Default)."""

import logging
import time
from datetime import UTC, datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.models.app_setting import AppSetting
from app.schemas.health import (
    RuntimeSettingsResponse,
    RuntimeSettingsUpdate,
    RuntimeSettingsValues,
)

logger = logging.getLogger(__name__)

RUNTIME_SETTINGS_ID = "default"
CACHE_TTL_SECONDS = 5.0
RUNTIME_SETTINGS_KEYS: frozenset[str] = frozenset(RuntimeSettingsValues.model_fields.keys())

# shortcut: in-process 5s TTL cache, upgrade to Redis pub/sub or version key if running
# multiple uvicorn workers and needing sub-second cross-worker propagation.
_cache_overrides: dict[str, Any] | None = None
_cache_updated_at: datetime | None = None
_cache_expires_at: float = 0.0


def invalidate_runtime_settings_cache() -> None:
    """Clear the in-process runtime settings override cache."""
    global _cache_overrides, _cache_updated_at, _cache_expires_at
    _cache_overrides = None
    _cache_updated_at = None
    _cache_expires_at = 0.0


def extract_runtime_values(settings: Settings) -> RuntimeSettingsValues:
    """Extract the 39 whitelisted runtime fields from a Settings instance."""
    data = {key: getattr(settings, key) for key in RUNTIME_SETTINGS_KEYS}
    return RuntimeSettingsValues.model_validate(data)


def sanitize_overrides(raw: object) -> dict[str, Any]:
    """Filter raw JSON overrides down to whitelisted non-None runtime keys only."""
    if not isinstance(raw, dict):
        return {}
    return {
        key: value
        for key, value in raw.items()
        if key in RUNTIME_SETTINGS_KEYS and value is not None
    }


async def load_overrides(
    session: AsyncSession,
    *,
    force_refresh: bool = False,
) -> tuple[dict[str, Any], datetime | None]:
    """Load sanitized DB overrides, using a short TTL cache for real AsyncSession instances."""
    global _cache_overrides, _cache_updated_at, _cache_expires_at
    use_cache = isinstance(session, AsyncSession)
    if (
        use_cache
        and not force_refresh
        and _cache_overrides is not None
        and time.monotonic() < _cache_expires_at
    ):
        return dict(_cache_overrides), _cache_updated_at

    row = await session.get(AppSetting, RUNTIME_SETTINGS_ID)
    # Guard isinstance because unit-test fake sessions may ignore the model arg.
    if isinstance(row, AppSetting):
        overrides = sanitize_overrides(row.overrides_json)
        updated_at = row.updated_at
    else:
        overrides = {}
        updated_at = None

    if use_cache:
        _cache_overrides = dict(overrides)
        _cache_updated_at = updated_at
        _cache_expires_at = time.monotonic() + CACHE_TTL_SECONDS

    return dict(overrides), updated_at


def apply_runtime_overrides(base: Settings, overrides: dict[str, Any]) -> Settings:
    """Merge validated whitelisted DB overrides on top of .env Settings."""
    clean = sanitize_overrides(overrides)
    if not clean:
        return base

    base_values = extract_runtime_values(base).model_dump()
    try:
        validated = RuntimeSettingsValues.model_validate({**base_values, **clean})
        valid_updates = {key: getattr(validated, key) for key in clean}
    except ValidationError:
        valid_updates = {}
        for key, value in clean.items():
            try:
                candidate = RuntimeSettingsValues.model_validate({**base_values, key: value})
                valid_updates[key] = getattr(candidate, key)
            except ValidationError:
                logger.warning("Ignoring invalid runtime override for key %s", key)

    if not valid_updates:
        return base
    return base.model_copy(update=valid_updates)


async def resolve_effective_settings(
    session: AsyncSession,
    base: Settings,
    *,
    force_refresh: bool = False,
) -> Settings:
    """Return Settings with whitelisted DB overrides applied over .env base values."""
    overrides, _ = await load_overrides(session, force_refresh=force_refresh)
    return apply_runtime_overrides(base, overrides)


async def get_runtime_settings_response(
    session: AsyncSession,
    base: Settings,
    *,
    force_refresh: bool = False,
) -> RuntimeSettingsResponse:
    """Build API response comparing effective values against .env defaults."""
    overrides, updated_at = await load_overrides(session, force_refresh=force_refresh)
    defaults = extract_runtime_values(base)
    effective = extract_runtime_values(apply_runtime_overrides(base, overrides))
    return RuntimeSettingsResponse(
        effective=effective,
        defaults=defaults,
        overridden_keys=sorted(overrides.keys()),
        updated_at=updated_at,
    )


async def update_runtime_settings(
    session: AsyncSession,
    base: Settings,
    payload: RuntimeSettingsUpdate,
) -> RuntimeSettingsResponse:
    """Persist partial runtime setting overrides (or reset) and invalidate cache."""
    row = await session.get(AppSetting, RUNTIME_SETTINGS_ID)
    existing = row if isinstance(row, AppSetting) else None

    if payload.reset_all:
        next_overrides: dict[str, Any] = {}
    else:
        next_overrides = sanitize_overrides(existing.overrides_json if existing else {})
        for field_name in payload.model_fields_set:
            if field_name == "reset_all":
                continue
            value = getattr(payload, field_name)
            if value is None:
                next_overrides.pop(field_name, None)
            else:
                next_overrides[field_name] = value

    # Validate merged state before persisting to PostgreSQL.
    base_values = extract_runtime_values(base).model_dump()
    RuntimeSettingsValues.model_validate({**base_values, **next_overrides})

    now = datetime.now(UTC)
    if existing is not None:
        existing.overrides_json = dict(next_overrides)
        existing.updated_at = now
        target = existing
    else:
        target = AppSetting(
            id=RUNTIME_SETTINGS_ID,
            overrides_json=dict(next_overrides),
            updated_at=now,
        )
        session.add(target)

    await session.commit()
    await session.refresh(target)
    invalidate_runtime_settings_cache()

    defaults = extract_runtime_values(base)
    effective = extract_runtime_values(apply_runtime_overrides(base, next_overrides))
    return RuntimeSettingsResponse(
        effective=effective,
        defaults=defaults,
        overridden_keys=sorted(next_overrides.keys()),
        updated_at=target.updated_at,
    )
