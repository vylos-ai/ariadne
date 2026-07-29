"""SQLAlchemy table definitions for the SQLite graph store.

Kept in its own module so the Alembic environment can import the metadata
without importing the store (and, through it, the migration runner).

The shape is deliberately dull: two tables of ``(id, type, JSON text)``. All
multi-hop traversal lives in Python in ``query.py``, so the database is durable,
indexed storage rather than a query engine, and ``properties`` /``evidence_ids``
stay opaque JSON text columns rather than being modelled relationally.
"""

from __future__ import annotations

from sqlalchemy import Column, Index, MetaData, Table, Text

metadata = MetaData()

nodes = Table(
    "nodes",
    metadata,
    Column("id", Text, primary_key=True),
    Column("type", Text, nullable=False),
    Column("properties", Text, nullable=False),
    Column("evidence_ids", Text, nullable=False),
    Index("nodes_type", "type"),
)

# SQLite foreign keys are off by default, so these REFERENCES clauses are
# documentation, not enforcement -- the dangling-endpoint guard lives in
# Python in SqliteGraphStore.add_edge so both backends behave identically.
edges = Table(
    "edges",
    metadata,
    Column("type", Text, nullable=False),
    Column("source", Text, nullable=False),
    Column("target", Text, nullable=False),
    Column("evidence_ids", Text, nullable=False),
    Index("edges_source", "source"),
    Index("edges_target", "target"),
)
