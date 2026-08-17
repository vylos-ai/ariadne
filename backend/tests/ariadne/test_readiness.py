"""Automation readiness computed from graph structure (docs/process-model.md §6).

The expected numbers on the gold fixture are hand-derived from the three
source transcripts (task 0062) and are the specification, not a snapshot of
whatever the code happens to say.
"""

import json
from pathlib import Path

import pytest

from app.ariadne.graph_store import InMemoryGraphStore, load_graph
from app.ariadne.readiness import readiness
from app.ariadne.schema import Edge, EdgeType, Node, NodeType

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"
#: The per-decision expectation, read from here *and* from the frontend's
#: `model.test.ts` (task 0068). The 3D drill-down draws exactly the set
#: readiness classifies, so one shared file is what keeps the picture and the
#: report from disagreeing -- checking each against its own copy of the
#: expectation would only prove that each agrees with itself.
DEPENDENCIES_PATH = FIXTURE_DIR / "decision_dependencies.json"
EXPECTED_DECISIONS = json.loads(DEPENDENCIES_PATH.read_text())["decisions"]


def _load_gold_store() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)
    return store


def _decision(report, decision_id):
    (found,) = [d for d in report.decisions if d.decision_id == decision_id]
    return found


@pytest.mark.parametrize("expected", EXPECTED_DECISIONS, ids=lambda e: e["decision_id"])
def test_gold_fixture_decisions(expected):
    """Every predicate leaf is collected, classified, and rests on named termini."""
    report = readiness(_load_gold_store())
    decision = _decision(report, expected["decision_id"])

    assert decision.verdict == expected["verdict"]
    assert [
        (e.element_id, e.element_class, list(e.systems), list(e.roles))
        for e in decision.elements
    ] == [
        (e["element_id"], e["element_class"], e["systems"], e["roles"])
        for e in expected["elements"]
    ]


def test_every_gold_decision_is_covered_by_the_shared_expectation():
    """A decision dropped from the shared file must not leave both sides green."""
    report = readiness(_load_gold_store())

    assert sorted(d.decision_id for d in report.decisions) == sorted(
        e["decision_id"] for e in EXPECTED_DECISIONS
    )


def test_gold_fixture_graph_wide_gaps():
    """Every non-system-backed element, whether or not a decision reads it.

    ``data-received-size`` is read by a step and no decision; it is the
    element that explains why nobody in the source thread can say whether the
    picking error was ops or the warehouse.
    """
    report = readiness(_load_gold_store())

    assert [(e.element_id, e.element_class, e.roles) for e in report.gaps] == [
        ("data-item-damaged", "human-only", ("role-warehouse",)),
        ("data-item-worn", "human-only", ("role-warehouse",)),
        ("data-received-size", "human-only", ("role-customer",)),
        ("data-tags-present", "human-only", ("role-warehouse",)),
    ]


def test_deleting_a_sourced_from_edge_propagates_to_the_decision():
    """The falsification the spec demands: the answer must be able to change."""
    gold = _load_gold_store()
    store = InMemoryGraphStore()
    for node in gold.all_nodes():
        store.add_node(node)
    for edge in gold.all_edges():
        if (
            edge.type == EdgeType.SOURCED_FROM
            and edge.source == "data-customer-resolution-preference"
        ):
            continue
        store.add_edge(edge)

    decision = _decision(readiness(store), "decision-customer-resolution")

    assert decision.verdict == "blocked"
    assert [(e.element_id, e.element_class) for e in decision.elements] == [
        ("data-customer-resolution-preference", "unsourced")
    ]


def test_derived_from_cycle_terminates_and_stays_transitive():
    """``readiness`` may be handed an unvalidated graph, so a cycle must not hang."""
    store = InMemoryGraphStore()
    for node_id, node_type in [
        ("d", NodeType.DECISION),
        ("a", NodeType.DATA_ELEMENT),
        ("b", NodeType.DATA_ELEMENT),
        ("sys", NodeType.SYSTEM),
    ]:
        store.add_node(Node(id=node_id, type=node_type))
    store.get_node("d").properties["predicate"] = {
        "op": "or",
        "args": [
            {"op": "and", "args": [{"op": "eq", "left": {"element": "a"}}]},
        ],
    }
    for edge_type, source, target in [
        (EdgeType.DERIVED_FROM, "a", "b"),
        (EdgeType.DERIVED_FROM, "b", "a"),
        (EdgeType.SOURCED_FROM, "b", "sys"),
    ]:
        store.add_edge(
            Edge(type=edge_type, source=source, target=target, evidence_ids=["e"])
        )

    decision = _decision(readiness(store), "d")

    assert decision.verdict == "automatable"
    assert [(e.element_id, e.element_class, e.systems) for e in decision.elements] == [
        ("a", "system-backed", ("sys",))
    ]
