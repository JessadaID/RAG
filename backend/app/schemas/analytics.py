"""Pydantic v2 schemas for Analytics & Reporting Dashboard."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class DashboardSummary(BaseModel):
    """Top-level KPI metrics for the selected reporting window."""

    total_requests: int = 0
    success_count: int = 0
    avg_latency_ms: float = 0.0
    p50_latency_ms: float = 0.0
    p95_latency_ms: float = 0.0
    avg_ttft_ms: float = 0.0
    p50_ttft_ms: float = 0.0
    p95_ttft_ms: float = 0.0
    total_prompt_tokens: int = 0
    total_completion_tokens: int = 0
    total_tokens: int = 0
    unique_employees: int = 0
    guard_blocked_count: int = 0
    guard_blocked_rate: float = 0.0
    no_context_count: int = 0
    no_context_rate: float = 0.0
    error_count: int = 0
    error_rate: float = 0.0


class DailyTrendPoint(BaseModel):
    """Aggregated daily request/token/latency point."""

    date: str
    requests: int = 0
    total_tokens: int = 0
    avg_latency_ms: float = 0.0
    avg_ttft_ms: float = 0.0
    guard_blocked: int = 0
    no_context: int = 0


class SystemUsageItem(BaseModel):
    """Token and request usage grouped by connected system (including Web UI)."""

    system_name: str
    source: str
    requests: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    avg_latency_ms: float = 0.0
    guard_blocked_rate: float = 0.0


class TopDocumentItem(BaseModel):
    """Most frequently cited document summary."""

    document_id: str
    filename: str
    citation_count: int = 0
    avg_score: float = 0.0


class TopQuestionItem(BaseModel):
    """Frequently asked question entry."""

    question: str
    count: int = 0
    avg_latency_ms: float = 0.0
    last_asked_at: datetime


class BranchUsageItem(BaseModel):
    """Usage summary grouped by branch."""

    branch: str
    requests: int = 0
    unique_employees: int = 0
    total_tokens: int = 0
    avg_latency_ms: float = 0.0


class EmployeeUsageItem(BaseModel):
    """Usage summary grouped by employee_id and branch."""

    employee_id: str
    branch: str
    requests: int = 0
    total_tokens: int = 0
    avg_latency_ms: float = 0.0
    last_used_at: datetime


class GuardrailCategoryCount(BaseModel):
    """Prompt guard block count per safety category."""

    category: str
    count: int = 0


class GuardrailBreakdown(BaseModel):
    """Summary of Prompt Guard blocks and No-Context refusals."""

    guard_blocked_count: int = 0
    guard_blocked_rate: float = 0.0
    no_context_count: int = 0
    no_context_rate: float = 0.0
    categories: list[GuardrailCategoryCount] = Field(default_factory=list)


class KnowledgeGapItem(BaseModel):
    """Unanswered question triggering No-Context Refusal."""

    question: str
    count: int = 0
    last_asked_at: datetime


class CollectionOption(BaseModel):
    """Collection dropdown option."""

    id: UUID
    name: str
    slug: str


class DashboardFilterOptions(BaseModel):
    """Available filter values for the Analytics Dashboard."""

    systems: list[str] = Field(default_factory=list)
    branches: list[str] = Field(default_factory=list)
    collections: list[CollectionOption] = Field(default_factory=list)


class DashboardResponse(BaseModel):
    """Full Analytics & Reporting Dashboard payload."""

    date_from: str
    date_to: str
    trend_granularity: Literal["day", "hour"] = "day"
    summary: DashboardSummary
    daily_trend: list[DailyTrendPoint] = Field(default_factory=list)
    by_system: list[SystemUsageItem] = Field(default_factory=list)
    top_documents: list[TopDocumentItem] = Field(default_factory=list)
    top_questions: list[TopQuestionItem] = Field(default_factory=list)
    by_branch: list[BranchUsageItem] = Field(default_factory=list)
    by_employee: list[EmployeeUsageItem] = Field(default_factory=list)
    guardrail_breakdown: GuardrailBreakdown
    knowledge_gaps: list[KnowledgeGapItem] = Field(default_factory=list)
    filter_options: DashboardFilterOptions
