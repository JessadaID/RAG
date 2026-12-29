"""Analytics SQL aggregation and streaming CSV export service for QueryUsageLog telemetry."""

import csv
import io
from collections.abc import AsyncIterator
from datetime import UTC, datetime, time, timedelta, timezone
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ValidationError
from app.models import Collection, QueryUsageLog
from app.schemas.analytics import (
    BranchUsageItem,
    CollectionOption,
    DailyTrendPoint,
    DashboardFilterOptions,
    DashboardResponse,
    DashboardSummary,
    EmployeeUsageItem,
    GuardrailBreakdown,
    GuardrailCategoryCount,
    KnowledgeGapItem,
    SystemUsageItem,
    TopDocumentItem,
    TopQuestionItem,
)

DEFAULT_REPORT_DAYS = 7
MAX_TOP_ITEMS = 10
MAX_DASHBOARD_TOP5 = 5
MAX_SEEDED_TREND_DAYS = 90
CSV_STREAM_BATCH_SIZE = 500
_UTF8_BOM = "\ufeff"
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")

CSV_HEADERS = [
    "created_at",
    "source",
    "system_name",
    "employee_id",
    "branch",
    "status",
    "model",
    "latency_ms",
    "ttft_ms",
    "rewrite_latency_ms",
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "guard_blocked",
    "guard_categories",
    "no_context_refusal",
    "raw_question",
    "normalized_question",
]


def _safe_rate(count: int, total: int) -> float:
    if total <= 0:
        return 0.0
    return round((count / total) * 100.0, 2)


def _parse_iso_date(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.strip())
    except ValueError as exc:
        raise ValidationError(
            f"Invalid ISO date format: '{value}'. Use YYYY-MM-DD or ISO-8601."
        ) from exc
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _resolve_tz(tz_offset_minutes: int) -> tuple[int, timezone]:
    clamped = max(-720, min(840, int(tz_offset_minutes)))
    return clamped, timezone(timedelta(minutes=clamped))


def resolve_date_range(
    *,
    days: int | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    tz_offset_minutes: int = 0,
) -> tuple[datetime, datetime]:
    """Resolve inclusive UTC start/end timestamps aligned to the caller's timezone offset."""
    _, tz = _resolve_tz(tz_offset_minutes)
    now_local = datetime.now(UTC).astimezone(tz)
    window_days = max(1, min(365, days or DEFAULT_REPORT_DAYS))

    if date_from or date_to:
        if date_to:
            end_dt = _parse_iso_date(date_to)
            if len(date_to.strip()) == 10:
                end_dt = datetime.combine(end_dt.date(), time.max, tzinfo=tz).astimezone(UTC)
        else:
            end_dt = datetime.combine(now_local.date(), time.max, tzinfo=tz).astimezone(UTC)

        if date_from:
            start_dt = _parse_iso_date(date_from)
            if len(date_from.strip()) == 10:
                start_dt = datetime.combine(start_dt.date(), time.min, tzinfo=tz).astimezone(UTC)
        else:
            end_local_date = end_dt.astimezone(tz).date()
            start_dt = datetime.combine(
                end_local_date - timedelta(days=window_days - 1),
                time.min,
                tzinfo=tz,
            ).astimezone(UTC)

        if start_dt > end_dt:
            raise ValidationError("date_from must be on or before date_to.")
        return start_dt, end_dt

    end_dt = datetime.combine(now_local.date(), time.max, tzinfo=tz).astimezone(UTC)
    start_dt = datetime.combine(
        now_local.date() - timedelta(days=window_days - 1),
        time.min,
        tzinfo=tz,
    ).astimezone(UTC)
    return start_dt, end_dt


def sanitize_csv_cell(value: object) -> object:
    """Prefix spreadsheet formula triggers so Excel does not execute user-supplied text."""
    if isinstance(value, str) and value and value[0] in _FORMULA_PREFIXES:
        return f"'{value}"
    return value


def _row_to_csv_line(values: list[object]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([sanitize_csv_cell(v) for v in values])
    return buf.getvalue()


def _usage_log_to_csv_values(row: QueryUsageLog) -> list[object]:
    return [
        row.created_at.isoformat() if row.created_at else "",
        row.source,
        row.system_name,
        row.employee_id or "",
        row.branch or "",
        row.status,
        row.model,
        row.latency_ms,
        row.ttft_ms if row.ttft_ms is not None else "",
        row.rewrite_latency_ms,
        row.prompt_tokens,
        row.completion_tokens,
        row.total_tokens,
        row.guard_blocked,
        "|".join(row.guard_categories_json or []),
        row.no_context_refusal,
        row.raw_question,
        row.normalized_question,
    ]


def format_logs_as_csv(logs: list[QueryUsageLog]) -> str:
    """Serialize QueryUsageLog rows as UTF-8 BOM CSV for clean Thai display in Excel."""
    parts = [_UTF8_BOM, _row_to_csv_line(list(CSV_HEADERS))]
    for row in logs:
        parts.append(_row_to_csv_line(_usage_log_to_csv_values(row)))
    return "".join(parts)


def _build_where_clause(
    *,
    start_dt: datetime,
    end_dt: datetime,
    system_name: str | None = None,
    branch: str | None = None,
    collection_id: UUID | None = None,
    source: str | None = None,
) -> tuple[str, dict[str, Any]]:
    conditions = ["created_at >= :start_dt", "created_at <= :end_dt"]
    params: dict[str, Any] = {"start_dt": start_dt, "end_dt": end_dt}
    if system_name:
        conditions.append("system_name = :system_name")
        params["system_name"] = system_name.strip()
    if branch:
        cleaned_branch = branch.strip()
        if cleaned_branch == "Web UI":
            conditions.append("(branch = 'Web UI' OR branch IS NULL)")
        else:
            conditions.append("branch = :branch")
            params["branch"] = cleaned_branch
    if collection_id is not None:
        conditions.append("collection_id = :collection_id")
        params["collection_id"] = collection_id
    if source:
        conditions.append("source = :source")
        params["source"] = source.strip()
    return " AND ".join(conditions), params


class AnalyticsService:
    """Computes Analytics Dashboard reports in PostgreSQL and streams CSV exports."""

    async def get_filter_options(self, session: AsyncSession) -> DashboardFilterOptions:
        sys_res = await session.execute(
            select(QueryUsageLog.system_name).distinct().order_by(QueryUsageLog.system_name)
        )
        systems = [str(r[0]) for r in sys_res.all() if r[0]]

        # shortcut: omit distinct branch list until searchable autocomplete is added (~9k branches).
        col_res = await session.execute(select(Collection).order_by(Collection.name))
        collections = [
            CollectionOption(id=c.id, name=c.name, slug=c.slug)
            for c in col_res.scalars().all()
        ]
        return DashboardFilterOptions(
            systems=systems,
            branches=[],
            collections=collections,
        )

    async def get_dashboard(
        self,
        session: AsyncSession,
        *,
        days: int | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        system_name: str | None = None,
        branch: str | None = None,
        collection_id: UUID | None = None,
        source: str | None = None,
        tz_offset_minutes: int = 0,
    ) -> DashboardResponse:
        offset, tz = _resolve_tz(tz_offset_minutes)
        start_dt, end_dt = resolve_date_range(
            days=days,
            date_from=date_from,
            date_to=date_to,
            tz_offset_minutes=offset,
        )
        where_sql, params = _build_where_clause(
            start_dt=start_dt,
            end_dt=end_dt,
            system_name=system_name,
            branch=branch,
            collection_id=collection_id,
            source=source,
        )
        top_params = {**params, "max_top": MAX_TOP_ITEMS}
        top5_params = {**params, "max_top5": MAX_DASHBOARD_TOP5}

        summary_row = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        COUNT(*)::int AS total_requests,
                        COUNT(*) FILTER (WHERE status = 'success')::int AS success_count,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms,
                        COALESCE(
                            PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY GREATEST(latency_ms, 0)),
                            0.0
                        )::double precision AS p50_ms,
                        COALESCE(
                            PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY GREATEST(latency_ms, 0)),
                            0.0
                        )::double precision AS p95_ms,
                        COALESCE(
                            AVG(CASE WHEN ttft_ms IS NOT NULL THEN GREATEST(ttft_ms, 0) END),
                            0.0
                        )::double precision AS avg_ttft_ms,
                        COALESCE(
                            PERCENTILE_CONT(0.50) WITHIN GROUP (
                                ORDER BY CASE WHEN ttft_ms IS NOT NULL THEN GREATEST(ttft_ms, 0) END
                            ),
                            0.0
                        )::double precision AS p50_ttft_ms,
                        COALESCE(
                            PERCENTILE_CONT(0.95) WITHIN GROUP (
                                ORDER BY CASE WHEN ttft_ms IS NOT NULL THEN GREATEST(ttft_ms, 0) END
                            ),
                            0.0
                        )::double precision AS p95_ttft_ms,
                        COALESCE(SUM(prompt_tokens), 0)::bigint AS prompt_tokens,
                        COALESCE(SUM(completion_tokens), 0)::bigint AS completion_tokens,
                        COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
                        COUNT(DISTINCT NULLIF(BTRIM(employee_id), ''))::int AS unique_employees,
                        COUNT(*) FILTER (WHERE guard_blocked)::int AS guard_blocked_count,
                        COUNT(*) FILTER (WHERE no_context_refusal)::int AS no_context_count,
                        COUNT(*) FILTER (WHERE status = 'error')::int AS error_count
                    FROM query_usage_logs
                    WHERE {where_sql}
                    """
                ),
                params,
            )
        ).mappings().one()

        total = int(summary_row["total_requests"] or 0)
        guard_blocked_count = int(summary_row["guard_blocked_count"] or 0)
        no_context_count = int(summary_row["no_context_count"] or 0)
        error_count = int(summary_row["error_count"] or 0)
        summary = DashboardSummary(
            total_requests=total,
            success_count=int(summary_row["success_count"] or 0),
            avg_latency_ms=round(float(summary_row["avg_ms"] or 0.0), 1),
            p50_latency_ms=round(float(summary_row["p50_ms"] or 0.0), 1),
            p95_latency_ms=round(float(summary_row["p95_ms"] or 0.0), 1),
            avg_ttft_ms=round(float(summary_row.get("avg_ttft_ms") or 0.0), 1),
            p50_ttft_ms=round(float(summary_row.get("p50_ttft_ms") or 0.0), 1),
            p95_ttft_ms=round(float(summary_row.get("p95_ttft_ms") or 0.0), 1),
            total_prompt_tokens=int(summary_row["prompt_tokens"] or 0),
            total_completion_tokens=int(summary_row["completion_tokens"] or 0),
            total_tokens=int(summary_row["total_tokens"] or 0),
            unique_employees=int(summary_row["unique_employees"] or 0),
            guard_blocked_count=guard_blocked_count,
            guard_blocked_rate=_safe_rate(guard_blocked_count, total),
            no_context_count=no_context_count,
            no_context_rate=_safe_rate(no_context_count, total),
            error_count=error_count,
            error_rate=_safe_rate(error_count, total),
        )

        # Seed hourly buckets (00:00-23:00) for single-day ranges, daily otherwise.
        local_start_date = start_dt.astimezone(tz).date()
        local_end_date = end_dt.astimezone(tz).date()
        span = (local_end_date - local_start_date).days
        if offset == 0:
            ts_expr = "created_at AT TIME ZONE 'UTC'"
            trend_params: dict[str, Any] = params
        else:
            ts_expr = "(created_at AT TIME ZONE 'UTC') + MAKE_INTERVAL(mins => :tz_offset)"
            trend_params = {**params, "tz_offset": offset}

        if span == 0:
            trend_granularity: Literal["day", "hour"] = "hour"
            # Omit ':00' in SQL literal because SQLAlchemy text() parses ':00' as a bind param.
            bucket_sql = f"TO_CHAR({ts_expr}, 'YYYY-MM-DD\"T\"HH24')"
        else:
            trend_granularity = "day"
            bucket_sql = f"TO_CHAR({ts_expr}, 'YYYY-MM-DD')"

        trend_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        {bucket_sql} AS day,
                        COUNT(*)::int AS requests,
                        COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms,
                        COALESCE(
                            AVG(CASE WHEN ttft_ms IS NOT NULL THEN GREATEST(ttft_ms, 0) END),
                            0.0
                        )::double precision AS avg_ttft_ms,
                        COUNT(*) FILTER (WHERE guard_blocked)::int AS guard_blocked,
                        COUNT(*) FILTER (WHERE no_context_refusal)::int AS no_context
                    FROM query_usage_logs
                    WHERE {where_sql}
                    GROUP BY day
                    ORDER BY day ASC
                    """
                ),
                trend_params,
            )
        ).mappings().all()

        daily_map: dict[str, DailyTrendPoint] = {}
        if span == 0:
            day_prefix = local_start_date.isoformat()
            for hour in range(24):
                bucket = f"{day_prefix}T{hour:02d}:00"
                daily_map[bucket] = DailyTrendPoint(date=bucket)
        elif 0 < span <= MAX_SEEDED_TREND_DAYS:
            for offset_day in range(span + 1):
                day_str = (local_start_date + timedelta(days=offset_day)).isoformat()
                daily_map[day_str] = DailyTrendPoint(date=day_str)
        for row in trend_rows:
            bucket_str = str(row["day"])
            if span == 0 and len(bucket_str) == 13:
                bucket_str = f"{bucket_str}:00"
            daily_map[bucket_str] = DailyTrendPoint(
                date=bucket_str,
                requests=int(row["requests"] or 0),
                total_tokens=int(row["total_tokens"] or 0),
                avg_latency_ms=round(float(row["avg_ms"] or 0.0), 1),
                avg_ttft_ms=round(float(row.get("avg_ttft_ms") or 0.0), 1),
                guard_blocked=int(row["guard_blocked"] or 0),
                no_context=int(row["no_context"] or 0),
            )
        daily_trend = [daily_map[k] for k in sorted(daily_map.keys())]

        sys_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        COALESCE(NULLIF(system_name, ''), 'Unknown') AS system_name,
                        COALESCE(NULLIF(source, ''), 'unknown') AS source,
                        COUNT(*)::int AS requests,
                        COALESCE(SUM(prompt_tokens), 0)::bigint AS prompt_tokens,
                        COALESCE(SUM(completion_tokens), 0)::bigint AS completion_tokens,
                        COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms,
                        COUNT(*) FILTER (WHERE guard_blocked)::int AS guard_count
                    FROM query_usage_logs
                    WHERE {where_sql}
                    GROUP BY 1, 2
                    ORDER BY total_tokens DESC, requests DESC
                    """
                ),
                params,
            )
        ).mappings().all()
        by_system = [
            SystemUsageItem(
                system_name=str(r["system_name"]),
                source=str(r["source"]),
                requests=int(r["requests"] or 0),
                prompt_tokens=int(r["prompt_tokens"] or 0),
                completion_tokens=int(r["completion_tokens"] or 0),
                total_tokens=int(r["total_tokens"] or 0),
                avg_latency_ms=round(float(r["avg_ms"] or 0.0), 1),
                guard_blocked_rate=_safe_rate(
                    int(r["guard_count"] or 0), int(r["requests"] or 0)
                ),
            )
            for r in sys_rows
        ]

        doc_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        COALESCE(cit->>'document_id', '') AS document_id,
                        COALESCE(cit->>'filename', 'unknown') AS filename,
                        COUNT(*)::int AS citation_count,
                        COALESCE(
                            AVG(NULLIF(cit->>'score', '')::double precision), 0.0
                        )::double precision AS avg_score
                    FROM query_usage_logs q
                    CROSS JOIN LATERAL jsonb_array_elements(q.citations_json) AS cit
                    WHERE {where_sql}
                      AND (
                          COALESCE(cit->>'document_id', '') <> ''
                          OR COALESCE(cit->>'filename', '') <> ''
                      )
                    GROUP BY
                        COALESCE(NULLIF(cit->>'document_id', ''), COALESCE(cit->>'filename', '')),
                        COALESCE(cit->>'document_id', ''),
                        COALESCE(cit->>'filename', 'unknown')
                    ORDER BY citation_count DESC
                    LIMIT :max_top
                    """
                ),
                top_params,
            )
        ).mappings().all()
        top_documents = [
            TopDocumentItem(
                document_id=str(r["document_id"]),
                filename=str(r["filename"]),
                citation_count=int(r["citation_count"] or 0),
                avg_score=round(float(r["avg_score"] or 0.0), 4),
            )
            for r in doc_rows
        ]

        q_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        BTRIM(COALESCE(NULLIF(normalized_question, ''), raw_question)) AS question,
                        COUNT(*)::int AS count,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms,
                        MAX(created_at) AS last_asked_at
                    FROM query_usage_logs
                    WHERE {where_sql}
                      AND BTRIM(COALESCE(NULLIF(normalized_question, ''), raw_question)) <> ''
                    GROUP BY 1
                    ORDER BY count DESC
                    LIMIT :max_top5
                    """
                ),
                top5_params,
            )
        ).mappings().all()
        top_questions = [
            TopQuestionItem(
                question=str(r["question"]),
                count=int(r["count"] or 0),
                avg_latency_ms=round(float(r["avg_ms"] or 0.0), 1),
                last_asked_at=r["last_asked_at"],
            )
            for r in q_rows
        ]

        gap_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        BTRIM(COALESCE(NULLIF(normalized_question, ''), raw_question)) AS question,
                        COUNT(*)::int AS count,
                        MAX(created_at) AS last_asked_at
                    FROM query_usage_logs
                    WHERE {where_sql}
                      AND no_context_refusal = TRUE
                      AND BTRIM(COALESCE(NULLIF(normalized_question, ''), raw_question)) <> ''
                    GROUP BY 1
                    ORDER BY count DESC
                    LIMIT :max_top5
                    """
                ),
                top5_params,
            )
        ).mappings().all()
        knowledge_gaps = [
            KnowledgeGapItem(
                question=str(r["question"]),
                count=int(r["count"] or 0),
                last_asked_at=r["last_asked_at"],
            )
            for r in gap_rows
        ]

        cat_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT cat, COUNT(*)::int AS count
                    FROM (
                        SELECT jsonb_array_elements_text(guard_categories_json) AS cat
                        FROM query_usage_logs
                        WHERE {where_sql}
                          AND guard_blocked = TRUE
                          AND jsonb_array_length(guard_categories_json) > 0
                        UNION ALL
                        SELECT 'Unspecified' AS cat
                        FROM query_usage_logs
                        WHERE {where_sql}
                          AND guard_blocked = TRUE
                          AND jsonb_array_length(guard_categories_json) = 0
                    ) expanded
                    GROUP BY cat
                    ORDER BY count DESC
                    LIMIT :max_top
                    """
                ),
                top_params,
            )
        ).mappings().all()
        guardrail_breakdown = GuardrailBreakdown(
            guard_blocked_count=guard_blocked_count,
            guard_blocked_rate=_safe_rate(guard_blocked_count, total),
            no_context_count=no_context_count,
            no_context_rate=_safe_rate(no_context_count, total),
            categories=[
                GuardrailCategoryCount(category=str(r["cat"]), count=int(r["count"] or 0))
                for r in cat_rows
            ],
        )

        branch_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        COALESCE(NULLIF(BTRIM(branch), ''), 'Web UI') AS branch,
                        COUNT(*)::int AS requests,
                        COUNT(DISTINCT NULLIF(BTRIM(employee_id), ''))::int AS unique_employees,
                        COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms
                    FROM query_usage_logs
                    WHERE {where_sql}
                    GROUP BY 1
                    ORDER BY requests DESC
                    LIMIT :max_top5
                    """
                ),
                top5_params,
            )
        ).mappings().all()
        by_branch = [
            BranchUsageItem(
                branch=str(r["branch"]),
                requests=int(r["requests"] or 0),
                unique_employees=int(r["unique_employees"] or 0),
                total_tokens=int(r["total_tokens"] or 0),
                avg_latency_ms=round(float(r["avg_ms"] or 0.0), 1),
            )
            for r in branch_rows
        ]

        emp_rows = (
            await session.execute(
                text(
                    f"""
                    SELECT
                        COALESCE(NULLIF(BTRIM(employee_id), ''), 'web-user') AS employee_id,
                        COALESCE(NULLIF(BTRIM(branch), ''), 'Web UI') AS branch,
                        COUNT(*)::int AS requests,
                        COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
                        COALESCE(AVG(GREATEST(latency_ms, 0)), 0.0)::double precision AS avg_ms,
                        MAX(created_at) AS last_used_at
                    FROM query_usage_logs
                    WHERE {where_sql}
                    GROUP BY 1, 2
                    ORDER BY requests DESC
                    LIMIT :max_top5
                    """
                ),
                top5_params,
            )
        ).mappings().all()
        by_employee = [
            EmployeeUsageItem(
                employee_id=str(r["employee_id"]),
                branch=str(r["branch"]),
                requests=int(r["requests"] or 0),
                total_tokens=int(r["total_tokens"] or 0),
                avg_latency_ms=round(float(r["avg_ms"] or 0.0), 1),
                last_used_at=r["last_used_at"],
            )
            for r in emp_rows
        ]

        filter_options = await self.get_filter_options(session)
        return DashboardResponse(
            date_from=local_start_date.isoformat(),
            date_to=local_end_date.isoformat(),
            trend_granularity=trend_granularity,
            summary=summary,
            daily_trend=daily_trend,
            by_system=by_system,
            top_documents=top_documents,
            top_questions=top_questions,
            by_branch=by_branch,
            by_employee=by_employee,
            guardrail_breakdown=guardrail_breakdown,
            knowledge_gaps=knowledge_gaps,
            filter_options=filter_options,
        )

    async def stream_csv(
        self,
        session: AsyncSession,
        *,
        days: int | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        system_name: str | None = None,
        branch: str | None = None,
        collection_id: UUID | None = None,
        source: str | None = None,
        tz_offset_minutes: int = 0,
    ) -> AsyncIterator[bytes]:
        """Stream filtered telemetry rows as UTF-8 BOM CSV in bounded batches."""
        start_dt, end_dt = resolve_date_range(
            days=days,
            date_from=date_from,
            date_to=date_to,
            tz_offset_minutes=tz_offset_minutes,
        )
        stmt = (
            select(QueryUsageLog)
            .where(QueryUsageLog.created_at >= start_dt, QueryUsageLog.created_at <= end_dt)
            .order_by(QueryUsageLog.created_at.desc())
            .execution_options(yield_per=CSV_STREAM_BATCH_SIZE)
        )
        if system_name:
            stmt = stmt.where(QueryUsageLog.system_name == system_name.strip())
        if branch:
            cleaned_branch = branch.strip()
            if cleaned_branch == "Web UI":
                stmt = stmt.where(
                    (QueryUsageLog.branch == "Web UI") | QueryUsageLog.branch.is_(None)
                )
            else:
                stmt = stmt.where(QueryUsageLog.branch == cleaned_branch)
        if collection_id is not None:
            stmt = stmt.where(QueryUsageLog.collection_id == collection_id)
        if source:
            stmt = stmt.where(QueryUsageLog.source == source.strip())

        yield (_UTF8_BOM + _row_to_csv_line(list(CSV_HEADERS))).encode("utf-8")
        result = await session.stream_scalars(stmt)
        async for row in result:
            yield _row_to_csv_line(_usage_log_to_csv_values(row)).encode("utf-8")
