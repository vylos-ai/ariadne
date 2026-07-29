"""SQLite-backed ``GraphStore`` implementation, on SQLAlchemy Core.

The ``GraphStore`` protocol (see ``graph_store.py``) was written with a
future Kùzu backend in mind, but Kùzu was archived by its vendor in October
2025. Ariadne needs durable, indexed storage rather than a query engine --
all multi-hop traversal lives in Python in ``query.py`` -- so the backend is
a single local SQLite file.

It is reached through SQLAlchemy rather than stdlib ``sqlite3`` for one
reason: Alembic. Schema change is now routine (see ``migrations.py``), and
before that an existing ``.db`` had no upgrade path at all. SQLAlchemy's
query builder buys little against two tables of ``(id, type, JSON text)``,
so usage here stays deliberately boring -- no ORM, no relational modelling
of ``properties`` / ``evidence_ids``.

Those columns are stored as JSON text and round-tripped through the same
``node_to_dict`` / ``node_from_dict`` / ``edge_to_dict`` / ``edge_from_dict``
helpers used by ``InMemoryGraphStore``, so there is exactly one serialization
path for the domain model regardless of backend. ``save()`` / ``load()``
remain JSON export/import, matching ``InMemoryGraphStore``, so existing
fixtures and the eval harness are backend-agnostic.
"""

from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import Row, create_engine, delete, literal_column, select
from sqlalchemy.dialects.sqlite import insert

from ariadne import migrations
from ariadne.schema import (
    Edge,
    EdgeType,
    Node,
    NodeType,
    edge_from_dict,
    edge_to_dict,
    node_from_dict,
    node_to_dict,
)
from ariadne.tables import edges, nodes

# ORDER BY rowid matches InMemoryGraphStore's insertion-ordered list --
# without it, SQLite's OR-optimizer may satisfy the two halves of a
# source/target WHERE clause from different indexes and return rows out of
# insertion order, which breaks the two backends' output parity.
_ROWID = literal_column("rowid")


class SqliteGraphStore:
    """SQLite-backed reference implementation of ``GraphStore``.

    SQLite foreign keys are off by default, so the ``REFERENCES`` clauses in
    the schema are documentation, not enforcement -- the dangling-endpoint
    guard in ``add_edge`` is implemented in Python to match
    ``InMemoryGraphStore``'s behaviour exactly (same error messages).

    Opening a store whose schema is older than this build raises
    ``migrations.SchemaOutOfDateError`` rather than writing against a
    mismatched shape. A store that does not exist yet is created at the head
    revision.
    """

    def __init__(self, path: str | Path) -> None:
        self._path = Path(path)
        if migrations.is_empty(self._path):
            migrations.upgrade(self._path)
        # check_same_thread=False: callers that serve this store over ASGI
        # (see web.py) dispatch requests from a worker thread distinct from
        # the one that opened the store. Access is still effectively
        # single-threaded per request; SQLite's own statement-level locking
        # covers the rest.
        self._engine = create_engine(
            migrations.database_url(self._path),
            connect_args={"check_same_thread": False},
        )
        with self._engine.connect() as conn:
            migrations.ensure_current(conn, self._path)

    def close(self) -> None:
        self._engine.dispose()

    def add_node(self, node: Node) -> None:
        data = node_to_dict(node)
        statement = insert(nodes).values(
            id=data["id"],
            type=data["type"],
            properties=json.dumps(data["properties"]),
            evidence_ids=json.dumps(data["evidence_ids"]),
        )
        statement = statement.on_conflict_do_update(
            index_elements=[nodes.c.id],
            set_={
                "type": statement.excluded.type,
                "properties": statement.excluded.properties,
                "evidence_ids": statement.excluded.evidence_ids,
            },
        )
        with self._engine.begin() as conn:
            conn.execute(statement)

    def add_edge(self, edge: Edge) -> None:
        if self.get_node(edge.source) is None:
            raise ValueError(
                f"cannot add edge: source node {edge.source!r} does not exist"
            )
        if self.get_node(edge.target) is None:
            raise ValueError(
                f"cannot add edge: target node {edge.target!r} does not exist"
            )
        data = edge_to_dict(edge)
        with self._engine.begin() as conn:
            conn.execute(
                insert(edges).values(
                    type=data["type"],
                    source=data["source"],
                    target=data["target"],
                    evidence_ids=json.dumps(data["evidence_ids"]),
                )
            )

    def get_node(self, node_id: str) -> Node | None:
        with self._engine.connect() as conn:
            row = conn.execute(select(nodes).where(nodes.c.id == node_id)).one_or_none()
        if row is None:
            return None
        return self._node_from_row(row)

    def neighbors(self, node_id: str, edge_type: EdgeType | None = None) -> list[Edge]:
        query = select(edges).where(
            (edges.c.source == node_id) | (edges.c.target == node_id)
        )
        if edge_type is not None:
            query = query.where(edges.c.type == edge_type.value)
        return self._edges_for(query.order_by(_ROWID))

    def by_type(self, type_: NodeType | EdgeType) -> list[Node] | list[Edge]:
        if isinstance(type_, NodeType):
            query = select(nodes).where(nodes.c.type == type_.value).order_by(_ROWID)
            with self._engine.connect() as conn:
                return [self._node_from_row(row) for row in conn.execute(query)]
        query = select(edges).where(edges.c.type == type_.value).order_by(_ROWID)
        return self._edges_for(query)

    def save(self, path: str | Path) -> None:
        with self._engine.connect() as conn:
            node_rows = conn.execute(select(nodes).order_by(_ROWID)).all()
            edge_rows = conn.execute(select(edges).order_by(_ROWID)).all()
        data = {
            "nodes": [node_to_dict(self._node_from_row(row)) for row in node_rows],
            "edges": [edge_to_dict(self._edge_from_row(row)) for row in edge_rows],
        }
        Path(path).write_text(json.dumps(data, indent=2))

    def load(self, path: str | Path) -> None:
        data = json.loads(Path(path).read_text())
        with self._engine.begin() as conn:
            conn.execute(delete(edges))
            conn.execute(delete(nodes))
        for node_data in data.get("nodes", []):
            self.add_node(node_from_dict(node_data))
        for edge_data in data.get("edges", []):
            self.add_edge(edge_from_dict(edge_data))

    def _edges_for(self, query) -> list[Edge]:
        with self._engine.connect() as conn:
            return [self._edge_from_row(row) for row in conn.execute(query)]

    @staticmethod
    def _node_from_row(row: Row) -> Node:
        return node_from_dict(
            {
                "id": row.id,
                "type": row.type,
                "properties": json.loads(row.properties),
                "evidence_ids": json.loads(row.evidence_ids),
            }
        )

    @staticmethod
    def _edge_from_row(row: Row) -> Edge:
        return edge_from_dict(
            {
                "type": row.type,
                "source": row.source,
                "target": row.target,
                "evidence_ids": json.loads(row.evidence_ids),
            }
        )
