"""Neo4j-backed ``GraphStore`` implementation, over the official Bolt driver.

This is Ariadne's durable graph store (task 0040), replacing the SQLite
backend that task 0035 built. The reversal is on the record in CLAUDE.md:
SQLite's whole argument was "no server to run", and once the deployment
baseline is a Docker Compose stack with Postgres and Traefik, that argument
stops describing anything -- while double-maintaining two schemas does.

**The layout is the point.** ``NodeType`` values are Neo4j *labels* and
``EdgeType`` values are Neo4j *relationship types*, not properties on a
generic ``:Node``/``:REL``. Storing them as properties would round-trip
perfectly and forfeit the entire reason to be on a graph database: Browser
and Bloom colour by label, and every Cypher pattern anyone will ever write
keys off relationship type. A shared ``:AriadneNode`` label rides alongside
so the uniqueness constraint on ``id`` can be declared once, and so
``clear()`` can empty Ariadne's graph without touching a co-tenant's.

**Property encoding**, decided here so ``node_to_dict``/``node_from_dict``
stay the only route between the domain model and storage:

* ``Node.properties`` is an arbitrary nested dict, and Neo4j property values
  may not be maps. It is JSON-encoded into a single ``properties`` string,
  as the retired SQLite store also did. Flattening it into top-level
  properties was rejected: it collides with ``id``/``seq`` and loses nesting.
* ``Edge.properties`` is encoded the same way and for the same reason -- a
  ``then`` edge's ``outcome``/``exceptional`` would otherwise be silently
  dropped on the Neo4j path only, which the conformance suite exists to
  catch.
* ``evidence_ids`` is a list of strings, which *is* a legal Neo4j property
  type, so it is stored natively rather than as JSON. Provenance is the thing
  people will query by hand (CLAUDE.md: provenance is first-class), and
  burying it in a JSON blob would make it invisible to Cypher.
* ``name`` is a **derived caption** (task 0045), the one deliberate exception
  to "properties live in the blob". It is ``labels._node_label(node)``, the
  same human-readable label the REST API and the vault use, lifted to a
  top-level property so ``MATCH (n) WHERE n.name CONTAINS 'RMA'`` works and so
  Browser/Bloom -- which probe for ``name`` first -- stop captioning nodes
  with ``evidence_ids``. The blob stays the source of truth: ``name`` is
  rewritten on *every* node write so it cannot drift, and is never read back
  (``_node_from_record`` ignores it), so the domain model is untouched and the
  conformance suite's Neo4j-vs-in-memory equality still holds. A node whose
  label is empty gets **no** ``name`` property rather than ``""`` -- an empty
  caption is worse than Browser's own fallback to ``id``.

Traversal deliberately stays in Python in ``query.py``. Moving it to Cypher
is a separate architectural change with its own justification -- the same
boundary task 0035 drew when it declined to move traversal into SQL.
"""

from __future__ import annotations

import json
import os
from itertools import count

from neo4j import Driver, GraphDatabase

from app.ariadne.labels import _node_label
from app.ariadne.schema import (
    Edge,
    EdgeType,
    Node,
    NodeType,
    edge_from_dict,
    node_from_dict,
    node_to_dict,
)

#: Label carried by every Ariadne node in addition to its ``NodeType`` label.
ARIADNE_LABEL = "AriadneNode"

#: URI schemes that address a Neo4j server. ``open_store`` dispatches on these.
URI_SCHEMES = (
    "bolt://",
    "bolt+s://",
    "bolt+ssc://",
    "neo4j://",
    "neo4j+s://",
    "neo4j+ssc://",
)

# Insertion order is part of the GraphStore contract -- InMemoryGraphStore
# returns a dict/list in insertion order and the conformance suite compares
# whole lists. Neo4j guarantees no scan order, so every node and relationship
# carries a monotonic `seq` and every read is ORDER BY seq. The counter is
# per-store and seeded from the database on connect, which is exactly as
# strong as the guarantee needs to be: order is only defined relative to one
# writer, and concurrent writers have no defined order to preserve anyway.
_SEQ = "seq"


def env_auth() -> tuple[str, str]:
    """Neo4j credentials from the environment.

    Read as plain environment variables rather than through the FastAPI
    template's ``app.core.config.Settings``, and that is deliberate: the
    domain core under ``app/ariadne/`` knows nothing about the web app, and
    importing ``Settings`` here would make the CLI refuse to open a graph
    without ``PROJECT_NAME`` and a Postgres DSN. This matches how ``llm.py``
    already reads ``ARIADNE_LLM_*``. Under Compose the ``.env`` values arrive
    as real environment variables, so both consumers see the same thing.
    """
    return (
        os.environ.get("NEO4J_USER", "neo4j"),
        os.environ.get("NEO4J_PASSWORD", ""),
    )


def _labels_clause(exclude: NodeType) -> str:
    """``REMOVE`` clause stripping every schema label except ``exclude``.

    An upsert may change a node's type, and a node left carrying two schema
    labels is unreadable. ``NodeType`` is a closed set of nine, so the stale
    labels can be named statically rather than reaching for dynamic labels.
    """
    stale = [f"`{t.value}`" for t in NodeType if t is not exclude]
    return "REMOVE n:" + ":".join(stale)


class Neo4jGraphStore:
    """Neo4j-backed implementation of ``GraphStore``."""

    def __init__(
        self,
        uri: str,
        auth: tuple[str, str] | None = None,
        database: str | None = None,
    ) -> None:
        self._driver: Driver = GraphDatabase.driver(uri, auth=auth or env_auth())
        self._database = database or os.environ.get("NEO4J_DATABASE") or None
        self._ensure_schema()
        self._node_seq = count(self._max_seq(f"MATCH (n:{ARIADNE_LABEL})", "n"))
        self._edge_seq = count(self._max_seq("MATCH ()-[n]->()", "n"))

    # -- lifecycle ---------------------------------------------------------

    def close(self) -> None:
        self._driver.close()

    def _run(self, query: str, **params) -> list:
        return self._driver.execute_query(
            query, params, database_=self._database
        ).records

    def _ensure_schema(self) -> None:
        """Create the constraint and indexes this store relies on.

        Uniqueness on ``id`` is what makes ``MERGE (n:AriadneNode {id: ...})``
        an upsert rather than a race. The per-label ``seq`` index is what keeps
        ``by_type`` -- a label scan returned in insertion order -- from
        degenerating into a sort of the whole label.
        """
        self._run(
            f"CREATE CONSTRAINT ariadne_node_id IF NOT EXISTS "
            f"FOR (n:{ARIADNE_LABEL}) REQUIRE n.id IS UNIQUE"
        )
        for node_type in NodeType:
            name = f"ariadne_seq_{node_type.value.lower()}"
            self._run(
                f"CREATE INDEX {name} IF NOT EXISTS "
                f"FOR (n:`{node_type.value}`) ON (n.{_SEQ})"
            )

    def _max_seq(self, match: str, alias: str) -> int:
        records = self._run(f"{match} RETURN coalesce(max({alias}.{_SEQ}), -1) AS m")
        return int(records[0]["m"]) + 1

    # -- writes ------------------------------------------------------------

    def add_node(self, node: Node) -> None:
        data = node_to_dict(node)
        self._run(
            f"MERGE (n:{ARIADNE_LABEL} {{id: $id}}) "
            f"ON CREATE SET n.{_SEQ} = $seq "
            f"{_labels_clause(node.type)} "
            f"SET n:`{node.type.value}`, "
            f"n.properties = $properties, n.evidence_ids = $evidence_ids, "
            # Unconditional, and null on purpose: Cypher deletes a property set
            # to null, so one statement covers "write the caption", "refresh a
            # changed caption" and "drop it when the label key is gone". Nothing
            # here can leave a stale or empty name behind.
            "n.name = $name",
            id=data["id"],
            seq=next(self._node_seq),
            properties=json.dumps(data["properties"]),
            evidence_ids=data["evidence_ids"],
            name=_node_label(node) or None,
        )

    def add_edge(self, edge: Edge) -> None:
        # Neo4j's MERGE would happily conjure missing endpoints, so the guard
        # is in Python and worded identically to InMemoryGraphStore's -- a
        # backend that diverges here is what the conformance suite exists for.
        if self.get_node(edge.source) is None:
            raise ValueError(
                f"cannot add edge: source node {edge.source!r} does not exist"
            )
        if self.get_node(edge.target) is None:
            raise ValueError(
                f"cannot add edge: target node {edge.target!r} does not exist"
            )
        # CREATE, not MERGE: InMemoryGraphStore appends, so two identical
        # edges are two edges. Deduplicating is entity resolution's job.
        self._run(
            f"MATCH (s:{ARIADNE_LABEL} {{id: $source}}), "
            f"(t:{ARIADNE_LABEL} {{id: $target}}) "
            f"CREATE (s)-[:`{edge.type.value}` "
            f"{{properties: $properties, evidence_ids: $evidence_ids, "
            f"{_SEQ}: $seq}}]->(t)",
            source=edge.source,
            target=edge.target,
            properties=json.dumps(edge.properties),
            evidence_ids=edge.evidence_ids,
            seq=next(self._edge_seq),
        )

    def clear(self) -> None:
        self._run(f"MATCH (n:{ARIADNE_LABEL}) DETACH DELETE n")
        self._node_seq = count()
        self._edge_seq = count()

    # -- reads -------------------------------------------------------------

    def get_node(self, node_id: str) -> Node | None:
        records = self._run(
            f"MATCH (n:{ARIADNE_LABEL} {{id: $id}}) "
            "RETURN n.id AS id, labels(n) AS labels, "
            "n.properties AS properties, n.evidence_ids AS evidence_ids",
            id=node_id,
        )
        if not records:
            return None
        return _node_from_record(records[0])

    def neighbors(self, node_id: str, edge_type: EdgeType | None = None) -> list[Edge]:
        type_filter = f":`{edge_type.value}`" if edge_type is not None else ""
        records = self._run(
            f"MATCH (s:{ARIADNE_LABEL})-[r{type_filter}]->(t:{ARIADNE_LABEL}) "
            "WHERE s.id = $id OR t.id = $id "
            f"{_EDGE_RETURN} ORDER BY r.{_SEQ}",
            id=node_id,
        )
        return [_edge_from_record(record) for record in records]

    def by_type(self, type_: NodeType | EdgeType) -> list[Node] | list[Edge]:
        if isinstance(type_, NodeType):
            records = self._run(
                f"MATCH (n:{ARIADNE_LABEL}:`{type_.value}`) "
                f"{_NODE_RETURN} ORDER BY n.{_SEQ}"
            )
            return [_node_from_record(record) for record in records]
        records = self._run(
            f"MATCH (s:{ARIADNE_LABEL})-[r:`{type_.value}`]->(t:{ARIADNE_LABEL}) "
            f"{_EDGE_RETURN} ORDER BY r.{_SEQ}"
        )
        return [_edge_from_record(record) for record in records]

    def all_nodes(self) -> list[Node]:
        records = self._run(
            f"MATCH (n:{ARIADNE_LABEL}) {_NODE_RETURN} ORDER BY n.{_SEQ}"
        )
        return [_node_from_record(record) for record in records]

    def all_edges(self) -> list[Edge]:
        records = self._run(
            f"MATCH (s:{ARIADNE_LABEL})-[r]->(t:{ARIADNE_LABEL}) "
            f"{_EDGE_RETURN} ORDER BY r.{_SEQ}"
        )
        return [_edge_from_record(record) for record in records]


_NODE_RETURN = (
    "RETURN n.id AS id, labels(n) AS labels, "
    "n.properties AS properties, n.evidence_ids AS evidence_ids"
)

_EDGE_RETURN = (
    "RETURN type(r) AS type, s.id AS source, t.id AS target, "
    "r.properties AS properties, r.evidence_ids AS evidence_ids"
)


def _node_type(labels: list[str]) -> str:
    """The one schema label on a node, ignoring ``:AriadneNode`` and any
    co-tenant labels the graph may have picked up."""
    for label in labels:
        if label in _NODE_TYPE_VALUES:
            return label
    raise ValueError(f"node carries no Ariadne node-type label: {labels!r}")


_NODE_TYPE_VALUES = {t.value for t in NodeType}


def _node_from_record(record) -> Node:
    return node_from_dict(
        {
            "id": record["id"],
            "type": _node_type(record["labels"]),
            "properties": json.loads(record["properties"]),
            "evidence_ids": list(record["evidence_ids"]),
        }
    )


def _edge_from_record(record) -> Edge:
    return edge_from_dict(
        {
            "type": record["type"],
            "source": record["source"],
            "target": record["target"],
            "properties": json.loads(record["properties"]),
            "evidence_ids": list(record["evidence_ids"]),
        }
    )
