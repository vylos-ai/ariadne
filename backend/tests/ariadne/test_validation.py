"""Tests for the validator: the trust boundary plus the tree/DAG invariants.

``validate`` **reports, never raises** (task 0038): a partial graph is a
normal intermediate state, and an extraction run that produced half a tree
must still be inspectable. Two families of rule live here:

* provenance -- evidence references that resolve to a real ``Evidence`` node,
  and non-``Evidence`` nodes carrying a resolvable label;
* structure -- the control-flow tree really is a tree, the data DAG really is
  acyclic, and every ``Decision`` predicate names data elements that exist.

The structural rules are not decoration. Reingold-Tilford is exact only on a
strict tree, so "exactly one parent, no cycles" is enforced rather than hoped
for (``docs/process-model.md`` §1).
"""

from pathlib import Path

from app.ariadne.graph_store import InMemoryGraphStore, load_graph
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from app.ariadne.validation import validate

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"


def _evidence(node_id: str = "evidence-a") -> Node:
    return Node(id=node_id, type=NodeType.EVIDENCE, properties={"source": "x.txt"})


def _node(node_id: str, node_type: NodeType, **properties) -> Node:
    return Node(
        id=node_id,
        type=node_type,
        properties={"name": node_id, **properties},
        evidence_ids=["evidence-a"],
    )


def _edge(edge_type: EdgeType, source: str, target: str) -> Edge:
    return Edge(
        type=edge_type, source=source, target=target, evidence_ids=["evidence-a"]
    )


def _kinds(store: InMemoryGraphStore) -> list[str]:
    return [violation.kind for violation in validate(store)]


def _eq(element_id: str) -> dict:
    return {"op": "eq", "left": {"element": element_id}, "right": {"const": True}}


def _tree_store() -> InMemoryGraphStore:
    """Process -> step-a -> step-b. The smallest well-formed tree."""
    store = InMemoryGraphStore()
    store.add_node(_evidence())
    store.add_node(_node("process-p", NodeType.PROCESS))
    store.add_node(_node("step-a", NodeType.STEP))
    store.add_node(_node("step-b", NodeType.STEP))
    store.add_edge(_edge(EdgeType.THEN, "process-p", "step-a"))
    store.add_edge(_edge(EdgeType.THEN, "step-a", "step-b"))
    return store


# -- the gold standard ------------------------------------------------------


def test_gold_tree_has_zero_violations():
    """The hand-built gold standard is what "correct" means (task 0062).

    If this fails, the invariant is wrong, not the fixture.
    """
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)

    assert validate(store) == []


def test_a_well_formed_tree_has_zero_violations():
    assert validate(_tree_store()) == []


# -- provenance -------------------------------------------------------------


def test_dangling_node_evidence_reference_is_reported():
    store = _tree_store()
    store.get_node("step-a").evidence_ids = ["evidence-does-not-exist"]

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].kind == "dangling_evidence"
    assert violations[0].subject == "step-a"
    assert "evidence-does-not-exist" in violations[0].message


def test_evidence_reference_pointing_at_non_evidence_node_is_reported():
    store = _tree_store()
    store.all_edges()[0].evidence_ids = ["step-b"]  # exists, but isn't Evidence

    violations = validate(store)

    assert len(violations) == 1
    assert violations[0].kind == "evidence_wrong_type"
    assert "not an Evidence node" in violations[0].message


def test_evidenced_by_edge_with_no_evidence_ids_is_not_a_violation():
    store = _tree_store()
    store.add_edge(
        Edge(type=EdgeType.EVIDENCED_BY, source="step-a", target="evidence-a")
    )

    assert validate(store) == []


def test_non_evidence_node_without_a_resolvable_label_is_reported():
    store = _tree_store()
    store.get_node("step-b").properties = {"description": "somebody does something"}

    violations = validate(store)

    assert [v.kind for v in violations] == ["missing_label"]
    assert violations[0].subject == "step-b"


def test_evidence_node_labelled_only_by_source_is_not_reported():
    store = InMemoryGraphStore()
    store.add_node(
        Node(id="ev-1", type=NodeType.EVIDENCE, properties={"source": "d.txt"})
    )

    assert validate(store) == []


# -- the tree: exactly one parent, no cycles --------------------------------


def test_tree_node_with_no_incoming_then_edge_is_reported():
    store = _tree_store()
    store.add_node(_node("step-orphan", NodeType.STEP))

    violations = validate(store)

    assert [v.kind for v in violations] == ["tree_parent"]
    assert violations[0].subject == "step-orphan"
    assert "0" in violations[0].message


def test_tree_node_with_two_incoming_then_edges_is_reported():
    store = _tree_store()
    store.add_node(_node("step-c", NodeType.STEP))
    store.add_edge(_edge(EdgeType.THEN, "step-a", "step-c"))
    store.add_edge(_edge(EdgeType.THEN, "step-b", "step-c"))

    violations = validate(store)

    assert [v.kind for v in violations] == ["tree_parent"]
    assert violations[0].subject == "step-c"
    assert "2" in violations[0].message


def test_process_with_an_incoming_then_edge_is_reported():
    # The Process is the tree root: nothing precedes it.
    store = _tree_store()
    store.add_node(_node("process-q", NodeType.PROCESS))
    store.add_edge(_edge(EdgeType.THEN, "step-b", "process-q"))

    violations = validate(store)

    assert [v.kind for v in violations] == ["tree_parent"]
    assert violations[0].subject == "process-q"


def test_decision_is_a_tree_node_and_needs_exactly_one_parent():
    store = _tree_store()
    store.add_node(_node("decision-d", NodeType.DECISION, predicate=_eq("data-x")))
    store.add_node(_node("data-x", NodeType.DATA_ELEMENT))

    assert _kinds(store) == ["tree_parent"]

    store.add_edge(_edge(EdgeType.THEN, "step-b", "decision-d"))

    assert validate(store) == []


def test_then_edge_touching_a_non_tree_node_is_reported():
    store = _tree_store()
    store.add_node(_node("role-r", NodeType.ROLE))
    store.add_edge(_edge(EdgeType.THEN, "step-b", "role-r"))

    violations = validate(store)

    assert [v.kind for v in violations] == ["then_bad_endpoint"]
    assert "Role" in violations[0].message


def test_cycle_in_then_is_reported():
    store = _tree_store()
    store.add_edge(_edge(EdgeType.THEN, "step-b", "step-a"))

    kinds = _kinds(store)

    assert "then_cycle" in kinds


# -- the DAG: derived_from and sourced_from ---------------------------------


def _dag_store() -> InMemoryGraphStore:
    store = _tree_store()
    store.add_node(_node("data-x", NodeType.DATA_ELEMENT))
    store.add_node(_node("data-y", NodeType.DATA_ELEMENT))
    store.add_edge(_edge(EdgeType.DERIVED_FROM, "data-x", "data-y"))
    return store


def test_a_well_formed_dag_has_zero_violations():
    assert validate(_dag_store()) == []


def test_derived_from_touching_a_non_data_element_is_reported():
    store = _dag_store()
    store.add_edge(_edge(EdgeType.DERIVED_FROM, "data-x", "step-a"))

    violations = validate(store)

    assert [v.kind for v in violations] == ["derived_from_bad_endpoint"]
    assert "Step" in violations[0].message


def test_cycle_in_derived_from_is_reported():
    store = _dag_store()
    store.add_edge(_edge(EdgeType.DERIVED_FROM, "data-y", "data-x"))

    kinds = _kinds(store)

    assert "derived_from_cycle" in kinds


def test_multi_parent_derived_from_is_not_a_violation():
    # Multi-parent is the whole point of the DAG layer -- it must not be
    # mistaken for the tree's one-parent rule.
    store = _dag_store()
    store.add_node(_node("data-z", NodeType.DATA_ELEMENT))
    store.add_edge(_edge(EdgeType.DERIVED_FROM, "data-x", "data-z"))

    assert validate(store) == []


def test_sourced_from_pointing_at_a_role_or_a_system_is_not_a_violation():
    store = _dag_store()
    store.add_node(_node("role-r", NodeType.ROLE))
    store.add_node(_node("system-s", NodeType.SYSTEM))
    store.add_edge(_edge(EdgeType.SOURCED_FROM, "data-x", "role-r"))
    store.add_edge(_edge(EdgeType.SOURCED_FROM, "data-y", "system-s"))

    assert validate(store) == []


def test_sourced_from_pointing_at_anything_else_is_reported():
    # A derivation chain terminates at a Role or a System -- that terminus is
    # what the automation-readiness computation reads.
    store = _dag_store()
    store.add_edge(_edge(EdgeType.SOURCED_FROM, "data-x", "step-a"))

    violations = validate(store)

    assert [v.kind for v in violations] == ["sourced_from_bad_target"]
    assert "Step" in violations[0].message


# -- decision predicates: the one link between the two layers ---------------


def _decision_store(predicate=None) -> InMemoryGraphStore:
    store = _tree_store()
    properties = {} if predicate is None else {"predicate": predicate}
    store.add_node(_node("decision-d", NodeType.DECISION, **properties))
    store.add_edge(_edge(EdgeType.THEN, "step-b", "decision-d"))
    store.add_node(_node("data-x", NodeType.DATA_ELEMENT))
    return store


def test_decision_with_a_predicate_naming_real_data_elements_is_not_a_violation():
    assert validate(_decision_store(_eq("data-x"))) == []


def test_decision_with_no_predicate_is_reported():
    violations = validate(_decision_store())

    assert [v.kind for v in violations] == ["decision_predicate"]
    assert violations[0].subject == "decision-d"


def test_decision_predicate_naming_an_unknown_id_is_reported():
    violations = validate(_decision_store(_eq("data-does-not-exist")))

    assert [v.kind for v in violations] == ["decision_predicate"]
    assert "data-does-not-exist" in violations[0].message


def test_decision_predicate_naming_a_non_data_element_is_reported():
    violations = validate(_decision_store(_eq("step-a")))

    assert [v.kind for v in violations] == ["decision_predicate"]
    assert "Step" in violations[0].message


def test_every_leaf_of_a_nested_predicate_is_checked():
    predicate = {"op": "and", "args": [_eq("data-x"), _eq("data-nope")]}

    violations = validate(_decision_store(predicate))

    assert [v.kind for v in violations] == ["decision_predicate"]
    assert "data-nope" in violations[0].message
