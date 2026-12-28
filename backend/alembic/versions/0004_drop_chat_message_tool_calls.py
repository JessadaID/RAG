"""Drop tool_calls_json column from chat_messages.

Revision ID: 0004_drop_chat_message_tool_calls
Revises: 0003_drop_chat_message_cache_hit
Create Date: 2026-12-28 14:21:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004_drop_tool_calls"
down_revision: str | Sequence[str] | None = "0003_drop_chat_message_cache_hit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Drop tool_calls_json column from chat_messages."""
    op.drop_column("chat_messages", "tool_calls_json")


def downgrade() -> None:
    """Restore tool_calls_json JSONB column defaulting to empty array."""
    op.add_column(
        "chat_messages",
        sa.Column(
            "tool_calls_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
