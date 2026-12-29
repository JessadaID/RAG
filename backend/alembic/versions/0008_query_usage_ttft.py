"""Add nullable ttft_ms column to query_usage_logs.

Revision ID: 0008_query_usage_ttft
Revises: 0007_users
Create Date: 2026-12-29 14:25:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_query_usage_ttft"
down_revision: str | Sequence[str] | None = "0007_users"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add nullable Time-To-First-Token (ttft_ms) telemetry column."""
    op.add_column("query_usage_logs", sa.Column("ttft_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    """Drop ttft_ms column from query_usage_logs."""
    op.drop_column("query_usage_logs", "ttft_ms")
