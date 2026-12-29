"""Create api_keys and query_usage_logs tables.

Revision ID: 0005_api_keys_and_usage_logs
Revises: 0004_drop_tool_calls
Create Date: 2026-12-28 15:52:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005_api_keys_and_usage_logs"
down_revision: str | Sequence[str] | None = "0004_drop_tool_calls"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create api_keys and query_usage_logs tables with analytics indexes."""
    op.create_table(
        "api_keys",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("system_name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("token_prefix", sa.String(length=24), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column(
            "allowed_collection_ids",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column(
            "is_active",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("token_hash", name="uq_api_keys_token_hash"),
    )
    op.create_index("idx_api_keys_system_name", "api_keys", ["system_name"])

    op.create_table(
        "query_usage_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "api_key_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("api_keys.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("system_name", sa.String(length=120), nullable=False),
        sa.Column(
            "collection_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("collections.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "session_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("chat_sessions.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("employee_id", sa.String(length=100), nullable=True),
        sa.Column("branch", sa.String(length=120), nullable=True),
        sa.Column("raw_question", sa.Text(), nullable=False),
        sa.Column("normalized_question", sa.String(length=300), nullable=False),
        sa.Column("model", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("latency_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("rewrite_latency_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("total_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="success"),
        sa.Column("guard_blocked", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "guard_categories_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "no_context_refusal",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column(
            "citations_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index("idx_query_usage_logs_created_at", "query_usage_logs", ["created_at"])
    op.create_index("idx_query_usage_logs_system_name", "query_usage_logs", ["system_name"])
    op.create_index("idx_query_usage_logs_branch", "query_usage_logs", ["branch"])
    op.create_index("idx_query_usage_logs_employee_id", "query_usage_logs", ["employee_id"])
    op.create_index("idx_query_usage_logs_collection_id", "query_usage_logs", ["collection_id"])
    op.create_index("idx_query_usage_logs_status", "query_usage_logs", ["status"])
    op.create_index(
        "idx_query_usage_logs_normalized_question",
        "query_usage_logs",
        ["normalized_question"],
    )


def downgrade() -> None:
    """Drop query_usage_logs and api_keys tables."""
    op.drop_table("query_usage_logs")
    op.drop_table("api_keys")
