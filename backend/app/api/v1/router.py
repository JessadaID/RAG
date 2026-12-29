"""API v1 router aggregation."""

from fastapi import APIRouter, Depends

from app.api.deps import require_admin_auth
from app.api.v1 import (
    analytics,
    api_keys,
    chat,
    collections,
    documents,
    external,
    health,
    settings,
)

_admin_deps = [Depends(require_admin_auth)]

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(collections.router, dependencies=_admin_deps)
api_router.include_router(documents.router, dependencies=_admin_deps)
api_router.include_router(chat.router, dependencies=_admin_deps)
api_router.include_router(settings.router, dependencies=_admin_deps)
api_router.include_router(health.router)
api_router.include_router(api_keys.router, dependencies=_admin_deps)
api_router.include_router(external.router)
api_router.include_router(analytics.router, dependencies=_admin_deps)
