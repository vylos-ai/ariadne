import json
from pathlib import Path

import pytest

from app.ariadne.graph_store import (
    GraphStore,
    InMemoryGraphStore,
    dump_graph,
    load_graph,
    open_store,
)
from app.ariadne.neo4j_store import URI_SCHEMES, Neo4jGraphStore
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from tests.neo4j_fixtures import connected_store, require_server, uri_from_env

GOLD_TREE_PATH = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "returned_order"
    / "gold_tree.json"
)


def _step(node_id: str, name: str) -> Node:
    return Node(id=node_id, type=NodeType.STEP, properties={"name": name})


def _role(node_id: str, name: str) -> Node:
    return Node(id=node_id, type=NodeType.ROLE, properties={"name": name})


@pytest.fixture(params=["memory", "neo4j"])
def store(request):
    """One conformance suite, every backend.

    Unlike a per-test ``tmp_path`` file, Neo4j is a shared server, so
    ``connected_store`` clears it on the way in and this fixture clears it
    again on the way out. Cross-test contamination here would surface as
    flakiness rather than as the isolation bug it is.
    """
    if request.param == "memory":
        yield InMemoryGraphStore()
        return
    store = connected_store()
    yield store
    store.clear()
    store.close()


def test_graph_store_is_a_graph_store(store):
    assert isinstance(store, GraphStore)


def test_add_node_and_get_node(store):
    node = _step("step-1", "Receive return request")
    store.add_node(node)
    assert store.get_node("step-1") == node


def test_get_node_missing_returns_none(store):
    assert store.get_node("nope") is None


def test_add_node_upserts_existing_id(store):
    store.add_node(_step("step-1", "Receive return request"))
    updated = _step("step-1", "Receive return request v2")
    store.add_node(updated)
    assert store.get_node("step-1") == updated
    assert len(store.by_type(NodeType.STEP)) == 1


def test_add_edge_requires_both_nodes_to_exist(store):
    store.add_node(_step("step-1", "Receive return request"))
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    with pytest.raises(ValueError, match="step-2"):
        store.add_edge(edge)


def test_add_edge_rejects_missing_source_node(store):
    store.add_node(_step("step-2", "Inspect item"))
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    with pytest.raises(ValueError, match="step-1"):
        store.add_edge(edge)


def test_add_edge_succeeds_when_both_nodes_exist(store):
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_step("step-2", "Inspect item"))
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(edge)
    assert edge in store.neighbors("step-1")


def test_neighbors_returns_edges_in_both_directions(store):
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_role("role-1", "Warehouse"))
    edge = Edge(
        type=EdgeType.PERFORMED_BY,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(edge)
    assert edge in store.neighbors("step-1")
    assert edge in store.neighbors("role-1")


def test_neighbors_filterable_by_edge_type(store):
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_step("step-2", "Inspect item"))
    store.add_node(_role("role-1", "Warehouse"))
    then_edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    performed_by_edge = Edge(
        type=EdgeType.PERFORMED_BY,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(then_edge)
    store.add_edge(performed_by_edge)

    then_only = store.neighbors("step-1", edge_type=EdgeType.THEN)
    assert then_only == [then_edge]

    performed_by_only = store.neighbors("step-1", edge_type=EdgeType.PERFORMED_BY)
    assert performed_by_only == [performed_by_edge]


def test_neighbors_for_unknown_node_returns_empty_list(store):
    assert store.neighbors("nope") == []


def test_neighbors_does_not_unique_on_source_target_pair(store):
    """Two differently-typed edges between the same node pair must both survive."""
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_step("step-2", "Inspect item"))
    then_edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    instance_of_edge = Edge(
        type=EdgeType.INSTANCE_OF,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(then_edge)
    store.add_edge(instance_of_edge)

    neighbors = store.neighbors("step-1")
    assert len(neighbors) == 2
    assert then_edge in neighbors
    assert instance_of_edge in neighbors


def test_by_type_filters_nodes(store):
    step = _step("step-1", "Receive return request")
    role = _role("role-1", "Warehouse")
    store.add_node(step)
    store.add_node(role)
    assert store.by_type(NodeType.STEP) == [step]
    assert store.by_type(NodeType.ROLE) == [role]
    assert store.by_type(NodeType.SYSTEM) == []


def test_by_type_filters_edges(store):
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_step("step-2", "Inspect item"))
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(edge)
    assert store.by_type(EdgeType.THEN) == [edge]
    assert store.by_type(EdgeType.READS) == []


def test_all_nodes_returns_every_node_regardless_of_type(store):
    step = _step("step-1", "Receive return request")
    role = _role("role-1", "Warehouse")
    store.add_node(step)
    store.add_node(role)

    assert sorted(store.all_nodes(), key=lambda n: n.id) == [role, step]


def test_all_edges_returns_every_edge_regardless_of_type(store):
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_role("role-1", "Warehouse"))
    performed_by = Edge(
        type=EdgeType.PERFORMED_BY,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    reads = Edge(
        type=EdgeType.READS,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(performed_by)
    store.add_edge(reads)

    assert sorted(store.all_edges(), key=lambda e: e.type.value) == [
        performed_by,
        reads,
    ]


def test_all_nodes_and_all_edges_are_empty_for_an_empty_store(store):
    assert store.all_nodes() == []
    assert store.all_edges() == []


def test_dump_and_load_graph_round_trips_with_no_data_loss(store, tmp_path):
    step = _step("step-1", "Receive return request")
    role = _role("role-1", "Warehouse")
    store.add_node(step)
    store.add_node(role)
    edge = Edge(
        type=EdgeType.PERFORMED_BY,
        source="step-1",
        target="role-1",
        evidence_ids=["evidence-1"],
    )
    store.add_edge(edge)

    path = tmp_path / "graph.json"
    dump_graph(store, path)

    restored = InMemoryGraphStore()
    load_graph(restored, path)

    assert restored.get_node("step-1") == step
    assert restored.get_node("role-1") == role
    assert restored.neighbors("step-1") == [edge]
    assert restored.by_type(NodeType.STEP) == [step]
    assert restored.by_type(EdgeType.PERFORMED_BY) == [edge]


def test_load_graph_replaces_any_existing_content(store, tmp_path):
    store.add_node(_step("step-1", "Receive return request"))
    path = tmp_path / "graph.json"
    dump_graph(store, path)

    target = InMemoryGraphStore()
    target.add_node(_role("role-stale", "Should not survive"))
    load_graph(target, path)

    assert target.get_node("role-stale") is None
    assert target.get_node("step-1") is not None


def test_dump_graph_preserves_the_on_disk_json_format(tmp_path):
    """The committed gold standard must survive a load/dump cycle byte-for-byte.

    This is the check that protects every existing ``graph.json`` on disk --
    the seam moved off the protocol, the format did not.
    """
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)

    path = tmp_path / "graph.json"
    dump_graph(store, path)

    assert json.loads(path.read_text()) == json.loads(GOLD_TREE_PATH.read_text())
    assert path.read_text() == GOLD_TREE_PATH.read_text()


def test_round_trip_through_neo4j_matches_the_in_memory_store(store):
    """A graph written through Neo4j and read back must be indistinguishable
    from the same graph in memory -- ``properties`` (JSON-encoded on the way
    in) and ``evidence_ids`` (a native Neo4j list) included."""
    nodes = [
        Node(
            id="step-1",
            type=NodeType.STEP,
            properties={"name": "Inspect item", "sla": {"hours": 24, "tags": ["a"]}},
            evidence_ids=["evidence-1", "evidence-2"],
        ),
        _role("role-1", "Warehouse"),
        Node(id="evidence-1", type=NodeType.EVIDENCE, properties={"source": "x.txt"}),
    ]
    edges = [
        Edge(
            type=EdgeType.PERFORMED_BY,
            source="step-1",
            target="role-1",
            evidence_ids=["evidence-1"],
        ),
        # A ``then`` edge's branch outcome must survive the round trip too --
        # it is what distinguishes two branches out of one Decision.
        Edge(
            type=EdgeType.THEN,
            source="step-1",
            target="role-1",
            properties={"outcome": "fail", "exceptional": True},
            evidence_ids=["evidence-1"],
        ),
        Edge(type=EdgeType.EVIDENCED_BY, source="step-1", target="evidence-1"),
    ]

    reference = InMemoryGraphStore()
    for target in (store, reference):
        for node in nodes:
            target.add_node(node)
        for edge in edges:
            target.add_edge(edge)

    assert store.all_nodes() == reference.all_nodes()
    assert store.all_edges() == reference.all_edges()
    assert store.get_node("step-1") == reference.get_node("step-1")
    assert store.neighbors("step-1") == reference.neighbors("step-1")


def test_open_store_json_suffix_opens_in_memory_store_and_loads(tmp_path):
    path = tmp_path / "graph.json"
    step = _step("step-1", "Receive return request")
    seed = InMemoryGraphStore()
    seed.add_node(step)
    dump_graph(seed, path)

    store = open_store(path)

    assert isinstance(store, InMemoryGraphStore)
    assert store.get_node("step-1") == step


def test_open_store_bolt_uri_opens_neo4j_store():
    require_server()
    store = open_store(uri_from_env())

    try:
        assert isinstance(store, Neo4jGraphStore)
        assert isinstance(store, GraphStore)
    finally:
        store.close()


@pytest.mark.parametrize("scheme", URI_SCHEMES)
def test_open_store_dispatches_on_uri_scheme_not_path_suffix(monkeypatch, scheme):
    """A server has no suffix to dispatch on, so the scheme check has to run
    first. Constructing is stubbed out: what is under test is the dispatch,
    not TLS variants of a connection to a server that isn't there."""
    opened = []
    monkeypatch.setattr(
        "app.ariadne.neo4j_store.Neo4jGraphStore",
        lambda uri: opened.append(uri) or "stub-store",
    )

    assert open_store(f"{scheme}example.internal:7687") == "stub-store"
    assert opened == [f"{scheme}example.internal:7687"]


def test_open_store_json_creates_an_empty_store_when_asked_to(tmp_path):
    path = tmp_path / "graph.json"

    store = open_store(path, create=True)

    assert isinstance(store, InMemoryGraphStore)
    assert store.by_type(NodeType.STEP) == []


def test_open_store_json_raises_for_a_missing_file_by_default(tmp_path):
    with pytest.raises(FileNotFoundError):
        open_store(tmp_path / "graph.json")


def test_open_store_rejects_unrecognised_suffix(tmp_path):
    path = tmp_path / "graph.txt"

    with pytest.raises(ValueError, match="unrecognised"):
        open_store(path)


def test_open_store_error_names_every_supported_location(tmp_path):
    """The error is the only documentation someone gets at 2am, so it must
    name the URI schemes -- and must stop offering the retired SQLite ones."""
    with pytest.raises(ValueError) as excinfo:
        open_store(tmp_path / "graph.txt")

    message = str(excinfo.value)
    assert ".json" in message
    for scheme in URI_SCHEMES:
        assert scheme in message
    assert ".db" not in message
    assert ".sqlite" not in message
