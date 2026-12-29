"""Tests for Analytics date validation, CSV formula sanitization, SQL dashboard, and stream CSV."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.core.exceptions import ValidationError
from app.models import Collection, QueryUsageLog
from app.services.analytics import (
    AnalyticsService,
    format_logs_as_csv,
    resolve_date_range,
    sanitize_csv_cell,
)


def test_resolve_date_range_supports_one_sided_and_validates() -> None:
    start, end = resolve_date_range(date_from="2026-12-01", date_to="2026-12-05")
    assert start.date().isoformat() == "2026-12-01"
    assert end.date().isoformat() == "2026-12-05"

    start_only, end_today = resolve_date_range(date_from="2026-12-01")
    assert start_only.date().isoformat() == "2026-12-01"
    assert end_today >= start_only

    start_from_end, end_only = resolve_date_range(days=5, date_to="2026-12-10")
    assert end_only.date().isoformat() == "2026-12-10"
    assert start_from_end.date().isoformat() == "2026-12-06"

    with pytest.raises(ValidationError):
        resolve_date_range(date_from="not-a-date")

    with pytest.raises(ValidationError):
        resolve_date_range(date_from="2026-12-10", date_to="2026-12-01")


def test_sanitize_csv_cell_and_bom_export() -> None:
    assert sanitize_csv_cell("=HYPERLINK('http://evil')") == "'=HYPERLINK('http://evil')"
    assert sanitize_csv_cell("+1+2") == "'+1+2"
    assert sanitize_csv_cell("-cmd") == "'-cmd"
    assert sanitize_csv_cell("@SUM(A1)") == "'@SUM(A1)"
    assert sanitize_csv_cell("ปกติ ภาษาไทย") == "ปกติ ภาษาไทย"
    assert sanitize_csv_cell(42) == 42

    logs = [
        QueryUsageLog(
            id=uuid4(),
            source="external_api",
            system_name="CRM",
            employee_id="EMP001",
            branch="BKK-HQ",
            raw_question="=1+1",
            normalized_question="ลาป่วยได้กี่วัน",
            model="qwen3:8b",
            latency_ms=400,
            prompt_tokens=100,
            completion_tokens=50,
            total_tokens=150,
            status="success",
            guard_blocked=False,
            guard_categories_json=[],
            no_context_refusal=False,
            citations_json=[],
            created_at=datetime.now(UTC),
        )
    ]
    csv_text = format_logs_as_csv(logs)
    assert csv_text.startswith("\ufeffcreated_at,source,system_name")
    assert "'=1+1" in csv_text
    assert "ลาป่วยได้กี่วัน" in csv_text


class _FakeAnalyticsSession:
    def __init__(self, logs: list[QueryUsageLog]) -> None:
        self._logs = logs
        self._call = 0
        self.queries: list[tuple[str, dict[str, object]]] = []

    async def execute(self, stmt: object, params: object | None = None) -> SimpleNamespace:
        sql = str(stmt)
        self.queries.append((sql, dict(params) if isinstance(params, dict) else {}))
        now = datetime.now(UTC)
        if "PERCENTILE_CONT" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    one=lambda: {
                        "total_requests": 4,
                        "success_count": 2,
                        "avg_ms": 375.0,
                        "p50_ms": 350.0,
                        "p95_ms": 580.0,
                        "avg_ttft_ms": 140.0,
                        "p50_ttft_ms": 120.0,
                        "p95_ttft_ms": 210.0,
                        "prompt_tokens": 220,
                        "completion_tokens": 130,
                        "total_tokens": 350,
                        "unique_employees": 2,
                        "guard_blocked_count": 1,
                        "no_context_count": 1,
                        "error_count": 0,
                    }
                )
            )
        if "TO_CHAR(" in sql:
            bucket = (
                f"{now.date().isoformat()}T13"
                if 'YYYY-MM-DD"T"HH24' in sql
                else now.date().isoformat()
            )
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "day": bucket,
                            "requests": 4,
                            "total_tokens": 350,
                            "avg_ms": 375.0,
                            "avg_ttft_ms": 140.0,
                            "guard_blocked": 1,
                            "no_context": 1,
                        }
                    ]
                )
            )
        if "GROUP BY 1, 2" in sql and "prompt_tokens" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "system_name": "CRM",
                            "source": "external_api",
                            "requests": 2,
                            "prompt_tokens": 220,
                            "completion_tokens": 130,
                            "total_tokens": 350,
                            "avg_ms": 500.0,
                            "guard_count": 0,
                        }
                    ]
                )
            )
        if "jsonb_array_elements(q.citations_json)" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "document_id": "doc-1",
                            "filename": "hr.pdf",
                            "citation_count": 2,
                            "avg_score": 0.85,
                        }
                    ]
                )
            )
        if "no_context_refusal = TRUE" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {"question": "นโยบายรถไฟฟ้า", "count": 1, "last_asked_at": now}
                    ]
                )
            )
        if "jsonb_array_elements_text" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [{"cat": "Jailbreak", "count": 1}]
                )
            )
        if "GROUP BY 1" in sql and "avg_ms" in sql and "unique_employees" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "branch": "BKK-HQ",
                            "requests": 2,
                            "unique_employees": 1,
                            "total_tokens": 350,
                            "avg_ms": 500.0,
                        }
                    ]
                )
            )
        if "GROUP BY 1, 2" in sql and "last_used_at" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "employee_id": "EMP001",
                            "branch": "BKK-HQ",
                            "requests": 2,
                            "total_tokens": 350,
                            "avg_ms": 500.0,
                            "last_used_at": now,
                        }
                    ]
                )
            )
        if "last_asked_at" in sql:
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    all=lambda: [
                        {
                            "question": "ลาป่วยได้กี่วัน",
                            "count": 2,
                            "avg_ms": 500.0,
                            "last_asked_at": now,
                        }
                    ]
                )
            )
        self._call += 1
        if "collections" in sql.lower():
            col = Collection(id=uuid4(), slug="hr", name="HR", tenant_id="default")
            return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [col]))
        return SimpleNamespace(all=lambda: [("CRM",)])

    async def stream_scalars(self, stmt: object):
        _ = stmt

        async def _iter():
            for row in self._logs:
                yield row

        return _iter()


async def test_analytics_service_sql_dashboard_and_stream_csv() -> None:
    log = QueryUsageLog(
        id=uuid4(),
        source="external_api",
        system_name="CRM",
        employee_id="EMP001",
        branch="BKK-HQ",
        raw_question="=EVIL()",
        normalized_question="ลาป่วยได้กี่วัน",
        model="qwen3:8b",
        latency_ms=400,
        prompt_tokens=100,
        completion_tokens=50,
        total_tokens=150,
        status="success",
        guard_blocked=False,
        guard_categories_json=[],
        no_context_refusal=False,
        citations_json=[],
        created_at=datetime.now(UTC),
    )
    service = AnalyticsService()
    session = _FakeAnalyticsSession([log])

    report = await service.get_dashboard(session, days=3)  # type: ignore[arg-type]
    assert report.summary.total_requests == 4
    assert report.summary.p50_latency_ms == 350.0
    assert report.summary.p95_latency_ms == 580.0
    assert report.summary.avg_ttft_ms == 140.0
    assert report.summary.p50_ttft_ms == 120.0
    assert report.summary.p95_ttft_ms == 210.0
    assert report.summary.guard_blocked_rate == 25.0
    assert report.by_system[0].system_name == "CRM"
    assert report.top_documents[0].filename == "hr.pdf"
    assert report.top_questions[0].question == "ลาป่วยได้กี่วัน"
    assert report.guardrail_breakdown.categories[0].category == "Jailbreak"
    assert report.knowledge_gaps[0].question == "นโยบายรถไฟฟ้า"
    assert report.by_branch[0].branch == "BKK-HQ"
    assert report.by_employee[0].employee_id == "EMP001"
    assert len(report.daily_trend) == 3

    top5_queries = [(sql, p) for sql, p in session.queries if "LIMIT :max_top5" in sql]
    assert len(top5_queries) == 4
    assert all(p.get("max_top5") == 5 for _, p in top5_queries)

    chunks = [
        chunk
        async for chunk in service.stream_csv(session, days=3)  # type: ignore[arg-type]
    ]
    csv_text = b"".join(chunks).decode("utf-8")
    assert csv_text.startswith("\ufeffcreated_at,source,system_name")
    assert ",latency_ms,ttft_ms,rewrite_latency_ms," in csv_text
    assert "'=EVIL()" in csv_text


async def test_analytics_service_single_day_hourly_trend() -> None:
    service = AnalyticsService()
    session = _FakeAnalyticsSession([])

    report = await service.get_dashboard(
        session,  # type: ignore[arg-type]
        days=1,
        tz_offset_minutes=420,
    )
    assert report.trend_granularity == "hour"
    assert len(report.daily_trend) == 24
    assert report.daily_trend[0].date.endswith("T00:00")
    assert report.daily_trend[-1].date.endswith("T23:00")
    assert report.date_from == report.date_to
    hourly_queries = [
        (sql, p) for sql, p in session.queries if 'YYYY-MM-DD"T"HH24' in sql
    ]
    assert len(hourly_queries) == 1
    assert hourly_queries[0][1].get("tz_offset") == 420
    assert ":00" not in hourly_queries[0][0]
    assert sum(p.requests for p in report.daily_trend) == 4
    hour_13 = next(p for p in report.daily_trend if p.date.endswith("T13:00"))
    assert hour_13.requests == 4
