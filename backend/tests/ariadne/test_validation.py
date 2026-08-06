"""Tests for the provenance validator: the trust-boundary gate described in
CLAUDE.md -- every edge and every non-trivial node property must trace back
to an ``Evidence`` node that actually exists in the graph.

``Edge.__post_init__`` already rejects a non-exempt edge with *no* evidence
ids at construction time, so these tests focus on what construction can't
catch: evidence references that don't resolve to any node, and evidence
references that resolve to a node that isn't an ``Evidence`` node.
"""

from pathlib import Path

from app.ariadne.graph_store import InMemoryGraphStore, load_graph
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from app.ariadne.validation import validate

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_GRAPH_PATH = FIXTURE_DIR / "gold_graph.json"


def _load_gold_store() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    load_graph(store, GOLD_GRAPH_PATH)
    return store


def _named_step(node_id: str, evidence_ids: list[str] | None = None) -> Node:
    """A ProcessStep with a label -- validate reports label-less non-Evidence
    nodes (0038), so fixtures that aren't testing that rule carry a name."""
    return Node(
        id=node_id,
        type=NodeType.PROCESS_STEP,
        properties={"name": node_id},
        evidence_ids=evidence_ids or [],
    )


def test_gold_graph_has_zero_violations():
    store = _load_gold_store()
    assert validate(store) == []


def test_dangling_node_evidence_reference_is_reported():
    store = InMemoryGraphStore()
    store.add_node(
        Node(
            id="step-a",
            type=NodeType.PROCESS_STEP,
            properties={"name": "Do the thing"},
            evidence_ids=["evidence-does-not-exist"],
        )
    )

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].subject == "step-a"
    assert "evidence-does-not-exist" in violations[0].message


def test_dangling_edge_evidence_reference_is_reported():
    store = InMemoryGraphStore()
    store.add_node(_named_step("step-a"))
    store.add_node(_named_step("step-b"))
    store.add_edge(
        Edge(
            type=EdgeType.TRIGGERS,
            source="step-a",
            target="step-b",
            evidence_ids=["evidence-does-not-exist"],
        )
    )

    violations = validate(store)

    assert len(violations) == 1
    assert "step-a" in violations[0].subject
    assert "step-b" in violations[0].subject
    assert "evidence-does-not-exist" in violations[0].message


def test_evidence_reference_pointing_at_non_evidence_node_is_reported():
    store = InMemoryGraphStore()
    store.add_node(_named_step("step-a"))
    store.add_node(_named_step("step-b"))
    store.add_edge(
        Edge(
            type=EdgeType.TRIGGERS,
            source="step-a",
            target="step-b",
            # step-b exists, but isn't an Evidence node.
            evidence_ids=["step-b"],
        )
    )

    violations = validate(store)

    assert len(violations) == 1
    assert "step-b" in violations[0].message
    assert "not an Evidence node" in violations[0].message


def _store_with_process_and_evidence() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    store.add_node(
        Node(id="evidence-a", type=NodeType.EVIDENCE, properties={"source": "x.txt"})
    )
    store.add_node(
        Node(
            id="process-returns",
            type=NodeType.PROCESS,
            properties={"name": "Handling a returned order"},
            evidence_ids=["evidence-a"],
        )
    )
    return store


def _add_part_of(store: InMemoryGraphStore, source: str, target: str) -> None:
    store.add_edge(
        Edge(
            type=EdgeType.PART_OF,
            source=source,
            target=target,
            evidence_ids=["evidence-a"],
        )
    )


def test_part_of_from_process_step_to_process_is_not_a_violation():
    store = _store_with_process_and_evidence()
    for node_type in (NodeType.PROCESS_STEP, NodeType.DECISION, NodeType.EXCEPTION):
        node_id = f"node-{node_type.value}"
        store.add_node(
            Node(
                id=node_id,
                type=node_type,
                properties={"name": node_id},
                evidence_ids=["evidence-a"],
            )
        )
        _add_part_of(store, node_id, "process-returns")

    assert validate(store) == []


def test_part_of_from_a_disallowed_node_type_is_reported():
    # Role/System/DataObject/Policy stay deliberately shared and unscoped.
    store = _store_with_process_and_evidence()
    store.add_node(
        Node(
            id="system-erp",
            type=NodeType.SYSTEM,
            properties={"name": "ERP"},
            evidence_ids=["evidence-a"],
        )
    )
    _add_part_of(store, "system-erp", "process-returns")

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].kind == "part_of_bad_source"
    assert "System" in violations[0].message


def test_part_of_pointing_at_a_non_process_node_is_reported():
    store = _store_with_process_and_evidence()
    store.add_node(_named_step("step-a", evidence_ids=["evidence-a"]))
    store.add_node(_named_step("step-b", evidence_ids=["evidence-a"]))
    _add_part_of(store, "step-a", "step-b")

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].kind == "part_of_bad_target"
    assert "ProcessStep" in violations[0].message


def test_a_step_may_belong_to_more_than_one_process():
    store = _store_with_process_and_evidence()
    store.add_node(
        Node(
            id="process-refunds",
            type=NodeType.PROCESS,
            properties={"name": "Issuing a refund"},
            evidence_ids=["evidence-a"],
        )
    )
    store.add_node(_named_step("step-a", evidence_ids=["evidence-a"]))
    _add_part_of(store, "step-a", "process-returns")
    _add_part_of(store, "step-a", "process-refunds")

    assert validate(store) == []


def test_evidenced_by_edge_with_no_evidence_ids_is_not_a_violation():
    store = InMemoryGraphStore()
    store.add_node(_named_step("step-a"))
    store.add_node(
        Node(id="evidence-a", type=NodeType.EVIDENCE, properties={"source": "x.txt"})
    )
    store.add_edge(
        Edge(type=EdgeType.EVIDENCED_BY, source="step-a", target="evidence-a")
    )

    assert validate(store) == []


def test_non_evidence_node_without_a_resolvable_label_is_reported():
    # Task 0038: such a node cannot be named in the vault, the UI or a query
    # result. It is reported, never raised -- a partially labelled graph is a
    # normal intermediate state (task 0036).
    store = InMemoryGraphStore()
    store.add_node(
        Node(
            id="step-a",
            type=NodeType.PROCESS_STEP,
            properties={"description": "somebody does something"},
        )
    )

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].kind == "missing_label"
    assert violations[0].subject == "step-a"


def test_node_with_a_label_is_not_reported_as_missing_one():
    store = InMemoryGraphStore()
    store.add_node(
        Node(id="step-a", type=NodeType.PROCESS_STEP, properties={"name": "Open RMA"})
    )

    assert validate(store) == []


def test_evidence_node_labelled_only_by_source_is_not_reported():
    store = InMemoryGraphStore()
    store.add_node(
        Node(id="ev-1", type=NodeType.EVIDENCE, properties={"source": "doc.txt"})
    )

    assert validate(store) == []
