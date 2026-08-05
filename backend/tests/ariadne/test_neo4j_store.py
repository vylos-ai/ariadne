"""Neo4j-specific tests: the storage shape the conformance suite can't see.

``test_graph_store.py`` proves ``Neo4jGraphStore`` behaves like every other
``GraphStore``. It cannot prove *how* the graph is laid out in Neo4j, and the
layout is the whole reason for choosing Neo4j: Browser and Bloom colour by
label, and Cypher patterns key off relationship type. A store that round-trips
perfectly while writing one undifferentiated ``:Node`` blob would pass the
conformance suite and forfeit the point, so these tests read the raw Cypher
back.
"""

from __future__ import annotations

import json

import pytest
from neo4j import GraphDatabase

from app.ariadne.neo4j_store import (
    ARIADNE_LABEL,
    Neo4jGraphStore,
    env_auth,
)
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from tests.neo4j_fixtures import connected_store, uri_from_env


@pytest.fixture
def store():
    store = connected_store()
    yield store
    store.clear()
    store.close()


@pytest.fixture
def driver():
    """A raw driver, so assertions read Neo4j rather than the store under test."""
    driver = GraphDatabase.driver(uri_from_env(), auth=env_auth())
    yield driver
    driver.close()


def _records(driver, query, **params):
    return driver.execute_query(query, params).records


def _seed(store):
    step = Node(
        id="step-1",
        type=NodeType.PROCESS_STEP,
        properties={"name": "Inspect item", "sla": {"hours": 24}},
        evidence_ids=["evidence-1"],
    )
    role = Node(id="role-1", type=NodeType.ROLE, properties={"name": "Clerk"})
    store.add_node(step)
    store.add_node(role)
    edge = Edge(
        type=EdgeType.OWNED_BY,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(edge)
    return step, role, edge


def test_node_types_are_neo4j_labels(store, driver):
    _seed(store)

    records = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL}) RETURN n.id AS id, labels(n) AS labels",
    )
    labels = {record["id"]: set(record["labels"]) for record in records}

    assert labels["step-1"] == {ARIADNE_LABEL, "ProcessStep"}
    assert labels["role-1"] == {ARIADNE_LABEL, "Role"}


def test_edge_types_are_neo4j_relationship_types(store, driver):
    _seed(store)

    records = _records(driver, "MATCH ()-[r]->() RETURN type(r) AS type")

    assert [record["type"] for record in records] == ["owned_by"]


def test_node_properties_are_json_encoded_into_one_property(store, driver):
    """Neo4j property values cannot be nested maps, and flattening
    ``Node.properties`` into top-level properties would collide with ``id``
    and lose the nesting. One JSON string keeps the round-trip lossless.

    The derived ``name`` caption (below) is the one deliberate exception, and
    it is a projection of this blob, never a second source of truth."""
    step, _, _ = _seed(store)

    record = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL} {{id: 'step-1'}}) RETURN properties(n) AS props",
    )[0]
    props = record["props"]

    assert json.loads(props["properties"]) == step.properties
    assert "sla" not in props  # not flattened
    assert set(props) == {"id", "seq", "properties", "evidence_ids", "name"}


def test_cypher_can_find_a_node_by_its_human_readable_name(store, driver):
    """The capability this exists for, so it is asserted through Cypher and
    not through the Python API (which could always read the JSON blob).

    Without a top-level ``name``, an agent asking "which step is Inspect
    item?" would have to fetch every node and JSON-parse it client-side, and
    Browser would caption the graph with ``evidence_ids``."""
    _seed(store)

    found = _records(
        driver,
        "MATCH (n:ProcessStep) WHERE n.name = 'Inspect item' RETURN n.id AS id",
    )
    contains = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL}) WHERE n.name CONTAINS 'ler' RETURN n.id AS id",
    )

    assert [record["id"] for record in found] == ["step-1"]
    assert [record["id"] for record in contains] == ["role-1"]


def test_name_falls_back_through_the_label_keys_like_node_label_does(store, driver):
    """``name`` is exactly ``labels._node_label``, so an Evidence node -- which
    has no ``name`` key, only ``summary`` -- still gets a caption."""
    store.add_node(
        Node(
            id="evidence-1",
            type=NodeType.EVIDENCE,
            properties={"summary": "Support inbox thread", "source": "email.txt"},
        )
    )

    record = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL} {{id: 'evidence-1'}}) RETURN n.name AS name",
    )[0]

    assert record["name"] == "Support inbox thread"


def test_name_is_rewritten_when_the_underlying_label_key_changes(store, driver):
    """Derived data rots on the update path, so that is the path under test:
    an upsert whose ``properties.name`` changed must not leave the old caption
    behind, and one that loses its label key must not leave a stale one."""
    store.add_node(Node(id="n-1", type=NodeType.ROLE, properties={"name": "Clerk"}))
    store.add_node(
        Node(id="n-1", type=NodeType.ROLE, properties={"name": "Returns Clerk"})
    )

    renamed = _records(
        driver, f"MATCH (n:{ARIADNE_LABEL} {{id: 'n-1'}}) RETURN n.name AS name"
    )[0]["name"]

    store.add_node(Node(id="n-1", type=NodeType.ROLE, properties={"headcount": 3}))
    props = _records(
        driver, f"MATCH (n:{ARIADNE_LABEL} {{id: 'n-1'}}) RETURN properties(n) AS p"
    )[0]["p"]

    assert renamed == "Returns Clerk"
    assert "name" not in props


def test_a_node_with_no_derivable_label_carries_no_name_property(store, driver):
    """``_node_label`` returns ``""`` when no label key is present. Writing
    that empty string would caption the node with nothing at all, which is
    worse than Browser's own fallback to ``id`` -- so the property is omitted.
    """
    store.add_node(Node(id="n-1", type=NodeType.SYSTEM, properties={"vendor": "SAP"}))

    props = _records(
        driver, f"MATCH (n:{ARIADNE_LABEL} {{id: 'n-1'}}) RETURN properties(n) AS p"
    )[0]["p"]

    assert "name" not in props


def test_name_does_not_leak_back_into_the_domain_model(store):
    """``properties`` stays the source of truth: ``name`` is written on the
    way out and ignored on the way in, so the graph read back is unchanged.
    (The conformance suite's Neo4j-vs-in-memory equality rests on this.)"""
    step, role, _ = _seed(store)

    assert store.get_node("step-1") == step
    assert store.all_nodes() == [step, role]


def test_re_adding_every_node_backfills_name_on_a_pre_0045_graph(store, driver):
    """The documented migration path for a graph written before this task:
    read the nodes back and write them again. ``add_node`` is an upsert whose
    ``seq`` is ``ON CREATE`` only, so insertion order and edges survive."""
    step, role, edge = _seed(store)
    driver.execute_query(f"MATCH (n:{ARIADNE_LABEL}) REMOVE n.name")

    for node in store.all_nodes():
        store.add_node(node)

    names = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL}) RETURN n.id AS id, n.name AS name ORDER BY n.seq",
    )
    assert [(r["id"], r["name"]) for r in names] == [
        ("step-1", "Inspect item"),
        ("role-1", "Clerk"),
    ]
    assert store.all_nodes() == [step, role]
    assert store.all_edges() == [edge]


def test_evidence_ids_are_stored_as_a_native_neo4j_list(store, driver):
    """A list of strings is a legal Neo4j property, so provenance stays
    queryable from Cypher/Browser instead of hiding inside a JSON blob --
    which is the reason to be on a graph database at all."""
    _seed(store)

    node_ids = _records(
        driver,
        f"MATCH (n:{ARIADNE_LABEL} {{id: 'step-1'}}) RETURN n.evidence_ids AS e",
    )[0]["e"]
    edge_ids = _records(driver, "MATCH ()-[r]->() RETURN r.evidence_ids AS e")[0]["e"]

    assert node_ids == ["evidence-1"]
    assert edge_ids == ["evidence-1"]


def test_a_uniqueness_constraint_on_node_id_exists(store, driver):
    constraints = _records(driver, "SHOW CONSTRAINTS")
    matching = [
        c
        for c in constraints
        if c["labelsOrTypes"] == [ARIADNE_LABEL] and c["properties"] == ["id"]
    ]

    assert matching, "expected a uniqueness constraint on (:AriadneNode).id"
    assert matching[0]["type"] == "UNIQUENESS"


def test_an_index_supports_by_type_for_every_node_type(store, driver):
    """``by_type`` is a label scan returned in insertion order, so every node
    label needs its ordering property indexed for that scan to stay cheap."""
    indexes = _records(driver, "SHOW INDEXES")
    indexed_labels = {
        index["labelsOrTypes"][0]
        for index in indexes
        if index["labelsOrTypes"] and index["properties"] == ["seq"]
    }

    assert {node_type.value for node_type in NodeType} <= indexed_labels


def test_add_node_upsert_replaces_a_changed_type_label(store, driver):
    """An upsert that changes a node's type must not leave the old label
    behind -- a node carrying two schema labels is unreadable."""
    store.add_node(Node(id="n-1", type=NodeType.PROCESS_STEP, properties={"n": "x"}))
    store.add_node(Node(id="n-1", type=NodeType.DECISION, properties={"n": "x"}))

    record = _records(
        driver, f"MATCH (n:{ARIADNE_LABEL} {{id: 'n-1'}}) RETURN labels(n) AS labels"
    )[0]

    assert set(record["labels"]) == {ARIADNE_LABEL, "Decision"}
    assert store.get_node("n-1").type is NodeType.DECISION


def test_clear_removes_ariadne_nodes_and_leaves_foreign_ones(store, driver):
    """``clear()`` empties the process graph, not somebody else's database."""
    _seed(store)
    driver.execute_query("CREATE (:NotOurs {id: 'foreign'})")

    store.clear()

    assert store.all_nodes() == []
    assert _records(driver, "MATCH (n:NotOurs) RETURN n.id AS id")[0]["id"] == "foreign"
    driver.execute_query("MATCH (n:NotOurs) DETACH DELETE n")


def test_the_store_persists_across_connections():
    """The Neo4j analogue of SQLite's close-and-reopen durability test, which
    the in-memory backend cannot express since it has no persistent handle.

    Opens its own store rather than taking the fixture's: the point is to drop
    the connection mid-test, which leaves nothing for the fixture to tear down.
    """
    store = connected_store()
    step, role, edge = _seed(store)
    store.close()

    reopened = Neo4jGraphStore(uri_from_env())
    try:
        assert reopened.get_node("step-1") == step
        assert reopened.get_node("role-1") == role
        assert reopened.neighbors("step-1") == [edge]
    finally:
        reopened.clear()
        reopened.close()


def test_credentials_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("NEO4J_USER", "someuser")
    monkeypatch.setenv("NEO4J_PASSWORD", "somepassword")

    assert env_auth() == ("someuser", "somepassword")
