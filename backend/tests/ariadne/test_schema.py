"""Tests for the tree/DAG domain model (``docs/process-model.md``, task 0063).

Control flow is a strict tree (``Process``/``Step``/``Decision``); data and
resources are a DAG (``DataElement``/``Activity``/``Role``/``System``);
``Evidence`` is provenance. The old homogeneous nine-type model is gone.
"""

import json
from pathlib import Path

import pytest

from app.ariadne.graph_store import InMemoryGraphStore, dump_graph, load_graph
from app.ariadne.schema import (
    EDGE_TYPES,
    NODE_TYPES,
    Edge,
    EdgeType,
    Node,
    NodeType,
    edge_from_dict,
    edge_to_dict,
    node_from_dict,
    node_to_dict,
)

GOLD_TREE_PATH = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "returned_order"
    / "gold_tree.json"
)


def test_node_types_are_the_eight_of_the_tree_dag_model():
    assert NODE_TYPES == {
        "Process",
        "Step",
        "Decision",
        "DataElement",
        "Activity",
        "Role",
        "System",
        "Evidence",
    }
    assert {t.value for t in NodeType} == NODE_TYPES


def test_edge_types_are_the_nine_of_the_tree_dag_model():
    assert EDGE_TYPES == {
        "then",
        "instance_of",
        "reads",
        "writes",
        "performed_by",
        "uses",
        "derived_from",
        "sourced_from",
        "evidenced_by",
    }
    assert {t.value for t in EdgeType} == EDGE_TYPES


def test_node_has_stable_id_type_properties_and_evidence():
    node = Node(
        id="step-1",
        type=NodeType.STEP,
        properties={"name": "Open RMA"},
        evidence_ids=["evidence-1"],
    )
    assert node.id == "step-1"
    assert node.type == NodeType.STEP
    assert node.properties == {"name": "Open RMA"}
    assert node.evidence_ids == ["evidence-1"]


def test_node_evidence_ids_default_empty():
    node = Node(id="ev-1", type=NodeType.EVIDENCE, properties={})
    assert node.evidence_ids == []


def test_edge_has_type_source_target_properties_and_evidence():
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        properties={"outcome": "pass"},
        evidence_ids=["evidence-1"],
    )
    assert edge.type == EdgeType.THEN
    assert edge.source == "step-1"
    assert edge.target == "step-2"
    assert edge.properties == {"outcome": "pass"}
    assert edge.evidence_ids == ["evidence-1"]


def test_edge_properties_default_empty():
    edge = Edge(
        type=EdgeType.THEN,
        source="step-1",
        target="step-2",
        evidence_ids=["evidence-1"],
    )
    assert edge.properties == {}


def test_edge_without_evidence_is_rejected():
    with pytest.raises(ValueError, match="evidence"):
        Edge(type=EdgeType.READS, source="step-1", target="data-1")


def test_edge_without_evidence_ids_list_but_empty_is_rejected():
    with pytest.raises(ValueError, match="evidence"):
        Edge(
            type=EdgeType.DERIVED_FROM,
            source="data-1",
            target="data-2",
            evidence_ids=[],
        )


def test_evidenced_by_edge_does_not_require_evidence():
    # An evidenced_by edge IS the provenance link itself, so it is exempt.
    edge = Edge(type=EdgeType.EVIDENCED_BY, source="step-1", target="evidence-1")
    assert edge.evidence_ids == []


def test_node_round_trips_through_dict_with_no_data_loss():
    node = Node(
        id="role-1",
        type=NodeType.ROLE,
        properties={"name": "Warehouse", "department": "Logistics"},
        evidence_ids=["evidence-1", "evidence-2"],
    )
    d = node_to_dict(node)
    assert d == {
        "id": "role-1",
        "type": "Role",
        "properties": {"name": "Warehouse", "department": "Logistics"},
        "evidence_ids": ["evidence-1", "evidence-2"],
    }
    assert node_from_dict(d) == node


def test_edge_round_trips_through_dict_with_no_data_loss():
    # ``then`` carries the branch outcome and the exceptional flag; there is
    # nowhere else in the model to put them, so losing them here loses the
    # meaning of the branch.
    edge = Edge(
        type=EdgeType.THEN,
        source="decision-1",
        target="step-2",
        properties={"outcome": "fail", "exceptional": True},
        evidence_ids=["evidence-1"],
    )
    d = edge_to_dict(edge)
    assert d == {
        "type": "then",
        "source": "decision-1",
        "target": "step-2",
        "properties": {"outcome": "fail", "exceptional": True},
        "evidence_ids": ["evidence-1"],
    }
    assert edge_from_dict(d) == edge


def test_edge_from_dict_defaults_missing_properties_to_empty():
    edge = edge_from_dict(
        {
            "type": "reads",
            "source": "step-1",
            "target": "data-1",
            "evidence_ids": ["evidence-1"],
        }
    )
    assert edge.properties == {}


def test_gold_tree_round_trips_byte_identically(tmp_path):
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)
    out = tmp_path / "graph.json"
    dump_graph(store, out)

    assert out.read_bytes() == GOLD_TREE_PATH.read_bytes()


def test_gold_tree_exercises_every_node_and_edge_type():
    # Strict equality both ways: a new type has to be reflected in the gold
    # standard deliberately, and the fixture must not use a type that no
    # longer exists.
    data = json.loads(GOLD_TREE_PATH.read_text())
    assert {n["type"] for n in data["nodes"]} == NODE_TYPES
    # Provenance in the gold standard travels on ``evidence_ids``, not on
    # separate ``evidenced_by`` edges, so that one type is legitimately unused.
    assert {e["type"] for e in data["edges"]} == EDGE_TYPES - {"evidenced_by"}


def test_all_node_types_constructible():
    for node_type in NodeType:
        node = Node(id=f"n-{node_type.value}", type=node_type, properties={})
        assert node.type == node_type


def test_all_edge_types_constructible_with_evidence():
    for edge_type in EdgeType:
        kwargs = {"type": edge_type, "source": "a", "target": "b"}
        if edge_type != EdgeType.EVIDENCED_BY:
            kwargs["evidence_ids"] = ["evidence-1"]
        edge = Edge(**kwargs)
        assert edge.type == edge_type
