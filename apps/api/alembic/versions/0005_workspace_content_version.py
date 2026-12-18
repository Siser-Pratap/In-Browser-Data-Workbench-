"""workspace content version

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-18 08:30:00.000000
"""
from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa


revision = "0005"
down_revision = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspaces",
        sa.Column("content_version", sa.Integer(), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("workspaces", "content_version")
