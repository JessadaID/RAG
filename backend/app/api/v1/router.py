"""API v1 router aggregation."""

from fastapi import APIRouter

from app.api.v1 import chat, collections, documents, health, settings

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(collections.router)
api_router.include_router(documents.router)
api_router.include_router(chat.router)
api_router.include_router(settings.router)
api_router.include_router(health.router)
