"""API v1 router aggregation."""

from fastapi import APIRouter, Depends

from app.api.deps import require_permission
from app.api.v1 import (
    analytics,
    api_keys,
    auth,
    chat,
    collections,
    documents,
    external,
    health,
    settings,
    users,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(collections.router)
api_router.include_router(documents.router)
api_router.include_router(
    chat.router, dependencies=[Depends(require_permission("chat:use"))]
)
api_router.include_router(settings.router)
api_router.include_router(health.router)
api_router.include_router(
    api_keys.router, dependencies=[Depends(require_permission("api_keys:manage"))]
)
api_router.include_router(external.router)
api_router.include_router(
    analytics.router, dependencies=[Depends(require_permission("dashboard:view"))]
)
