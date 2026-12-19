"""dataset pending upload key

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-18 15:00:00.000000
"""
from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa


revision = "0006"
down_revision = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "datasets", sa.Column("pending_storage_key", sa.String(length=500), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("datasets", "pending_storage_key")
