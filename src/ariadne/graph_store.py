"""Graph store: the backend-agnostic seam for the process graph.

``GraphStore`` is the protocol every backend must satisfy. ``InMemoryGraphStore``
is the reference implementation used for Phase 0-1: it keeps nodes/edges in
memory and can persist them losslessly to/from a JSON file.

The durable on-disk backend is SQLite (see ``sqlite_store.py``), not Kùzu:
Kùzu was archived by its vendor in October 2025, and Ariadne needs durable,
indexed storage rather than a query engine -- all multi-hop traversal already
lives in Python in ``query.py``. ``open_store()`` below picks a backend from
a path's suffix so callers (chiefly the CLI) don't need to know which one
they're getting.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Protocol, runtime_checkable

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


@runtime_checkable
class GraphStore(Protocol):
    """Backend-agnostic interface for the process graph store."""

    def add_node(self, node: Node) -> None: ...

    def add_edge(self, edge: Edge) -> None: ...

    def get_node(self, node_id: str) -> Node | None: ...

    def neighbors(
        self, node_id: str, edge_type: EdgeType | None = None
    ) -> list[Edge]: ...

    def by_type(self, type_: NodeType | EdgeType) -> list[Node] | list[Edge]: ...

    def all_nodes(self) -> list[Node]: ...

    def all_edges(self) -> list[Edge]: ...

    def clear(self) -> None: ...


class InMemoryGraphStore:
    """In-memory reference implementation of ``GraphStore``, JSON-persisted."""

    def __init__(self) -> None:
        self._nodes: dict[str, Node] = {}
        self._edges: list[Edge] = []

    def add_node(self, node: Node) -> None:
        self._nodes[node.id] = node

    def add_edge(self, edge: Edge) -> None:
        if edge.source not in self._nodes:
            raise ValueError(
                f"cannot add edge: source node {edge.source!r} does not exist"
            )
        if edge.target not in self._nodes:
            raise ValueError(
                f"cannot add edge: target node {edge.target!r} does not exist"
            )
        self._edges.append(edge)

    def get_node(self, node_id: str) -> Node | None:
        return self._nodes.get(node_id)

    def neighbors(self, node_id: str, edge_type: EdgeType | None = None) -> list[Edge]:
        return [
            edge
            for edge in self._edges
            if node_id in (edge.source, edge.target)
            and (edge_type is None or edge.type == edge_type)
        ]

    def by_type(self, type_: NodeType | EdgeType) -> list[Node] | list[Edge]:
        if isinstance(type_, NodeType):
            return [node for node in self._nodes.values() if node.type == type_]
        return [edge for edge in self._edges if edge.type == type_]

    def all_nodes(self) -> list[Node]:
        return list(self._nodes.values())

    def all_edges(self) -> list[Edge]:
        return list(self._edges)

    def clear(self) -> None:
        self._nodes.clear()
        self._edges.clear()


def dump_graph(store: GraphStore, path: str | Path) -> None:
    """Write ``store``'s full contents to ``path`` as JSON.

    Serialization is deliberately *not* a ``GraphStore`` method. It is one
    format shared by every backend, so one implementation over ``all_nodes``/
    ``all_edges`` serves them all -- including backends that have no file to
    save to, for which ``save(path)`` never had a sensible meaning.
    """
    data = {
        "nodes": [node_to_dict(node) for node in store.all_nodes()],
        "edges": [edge_to_dict(edge) for edge in store.all_edges()],
    }
    Path(path).write_text(json.dumps(data, indent=2))


def load_graph(store: GraphStore, path: str | Path) -> None:
    """Replace ``store``'s contents with the graph serialized at ``path``."""
    data = json.loads(Path(path).read_text())
    store.clear()
    for node_data in data.get("nodes", []):
        store.add_node(node_from_dict(node_data))
    for edge_data in data.get("edges", []):
        store.add_edge(edge_from_dict(edge_data))


def open_store(path: str | Path, create: bool = False) -> GraphStore:
    """Open a ``GraphStore`` backend inferred from ``path``'s suffix.

    ``.db`` / ``.sqlite`` opens (and creates, if missing) a ``SqliteGraphStore``
    at that path. ``.json`` opens an ``InMemoryGraphStore`` and loads it from
    that file; a missing file raises ``FileNotFoundError`` unless ``create``
    is set, in which case an empty store is returned -- writers (ingestion)
    want a graph that may not exist yet, readers want a typo to fail loudly.
    Any other suffix raises ``ValueError`` naming the supported suffixes
    rather than silently guessing a backend.
    """
    # Imported locally to avoid a circular import: sqlite_store.py imports
    # from this module at top level.
    from ariadne.sqlite_store import SqliteGraphStore

    suffix = Path(path).suffix
    if suffix in (".db", ".sqlite"):
        return SqliteGraphStore(path)
    if suffix == ".json":
        store = InMemoryGraphStore()
        if Path(path).exists() or not create:
            load_graph(store, path)
        return store
    raise ValueError(
        f"unrecognised graph store suffix {suffix!r} for {path!r} "
        "(expected one of: .json, .db, .sqlite)"
    )
