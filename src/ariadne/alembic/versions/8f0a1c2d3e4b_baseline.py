"""Baseline: nodes and edges as the stdlib sqlite3 implementation created them.

Revision ID: 8f0a1c2d3e4b
Revises:
Create Date: 2026-07-29
"""

import sqlalchemy as sa
from alembic import op

revision = "8f0a1c2d3e4b"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "nodes",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("type", sa.Text(), nullable=False),
        sa.Column("properties", sa.Text(), nullable=False),
        sa.Column("evidence_ids", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("nodes_type", "nodes", ["type"])
    op.create_table(
        "edges",
        sa.Column("type", sa.Text(), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("target", sa.Text(), nullable=False),
        sa.Column("evidence_ids", sa.Text(), nullable=False),
    )
    op.create_index("edges_source", "edges", ["source"])
    op.create_index("edges_target", "edges", ["target"])


def downgrade() -> None:
    op.drop_index("edges_target", table_name="edges")
    op.drop_index("edges_source", table_name="edges")
    op.drop_table("edges")
    op.drop_index("nodes_type", table_name="nodes")
    op.drop_table("nodes")
