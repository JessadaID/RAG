"""Drop cache_hit column from chat_messages.

Revision ID: 0003_drop_chat_message_cache_hit
Revises: 0002_add_chat_message_tool_calls
Create Date: 2026-12-28 13:55:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_drop_chat_message_cache_hit"
down_revision: str | Sequence[str] | None = "0002_add_chat_message_tool_calls"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Drop cache_hit column from chat_messages."""
    op.drop_column("chat_messages", "cache_hit")


def downgrade() -> None:
    """Restore cache_hit column defaulting to false."""
    op.add_column(
        "chat_messages",
        sa.Column("cache_hit", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
