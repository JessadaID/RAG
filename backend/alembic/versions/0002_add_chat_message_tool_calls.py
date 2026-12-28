"""Add tool_calls_json column to chat_messages.

Revision ID: 0002_add_chat_message_tool_calls
Revises: 0001_initial_schema
Create Date: 2026-12-01 11:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_add_chat_message_tool_calls"
down_revision: str | Sequence[str] | None = "0001_initial_schema"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add tool_calls_json JSONB column to chat_messages."""
    op.add_column(
        "chat_messages",
        sa.Column(
            "tool_calls_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )


def downgrade() -> None:
    """Remove tool_calls_json column from chat_messages."""
    op.drop_column("chat_messages", "tool_calls_json")
