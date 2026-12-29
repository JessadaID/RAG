"""Analytics & Reporting Dashboard and CSV export endpoints."""

from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_analytics_service, get_db
from app.schemas.analytics import DashboardResponse
from app.services.analytics import AnalyticsService

router = APIRouter(prefix="/analytics", tags=["Analytics"])


@router.get("/dashboard", response_model=DashboardResponse)
async def get_dashboard(
    days: int | None = Query(default=7, ge=1, le=365),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
    system_name: str | None = Query(default=None),
    branch: str | None = Query(default=None),
    collection_id: UUID | None = Query(default=None),
    source: str | None = Query(default=None),
    tz_offset_minutes: int = Query(default=0, ge=-720, le=840),
    session: AsyncSession = Depends(get_db),
    service: AnalyticsService = Depends(get_analytics_service),
) -> DashboardResponse:
    """Return aggregated usage, latency, token, citation, branch, and guardrail analytics."""
    return await service.get_dashboard(
        session,
        days=days,
        date_from=date_from,
        date_to=date_to,
        system_name=system_name,
        branch=branch,
        collection_id=collection_id,
        source=source,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.get("/export.csv")
async def export_analytics_csv(
    days: int | None = Query(default=7, ge=1, le=365),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
    system_name: str | None = Query(default=None),
    branch: str | None = Query(default=None),
    collection_id: UUID | None = Query(default=None),
    source: str | None = Query(default=None),
    tz_offset_minutes: int = Query(default=0, ge=-720, le=840),
    session: AsyncSession = Depends(get_db),
    service: AnalyticsService = Depends(get_analytics_service),
) -> StreamingResponse:
    """Stream filtered query usage telemetry as UTF-8 BOM CSV."""
    return StreamingResponse(
        service.stream_csv(
            session,
            days=days,
            date_from=date_from,
            date_to=date_to,
            system_name=system_name,
            branch=branch,
            collection_id=collection_id,
            source=source,
            tz_offset_minutes=tz_offset_minutes,
        ),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="rag-usage-report.csv"',
        },
    )
