"""Create app_settings table for runtime settings overrides.

Revision ID: 0006_app_settings
Revises: 0005_api_keys_and_usage_logs
Create Date: 2026-12-29 10:05:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006_app_settings"
down_revision: str | Sequence[str] | None = "0005_api_keys_and_usage_logs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create singleton app_settings table for non-secret runtime overrides."""
    op.create_table(
        "app_settings",
        sa.Column("id", sa.String(length=32), primary_key=True, nullable=False),
        sa.Column(
            "overrides_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )


def downgrade() -> None:
    """Drop app_settings table."""
    op.drop_table("app_settings")
