"""Tests for entity resolution: collapsing duplicate/near-duplicate nodes.

See CLAUDE.md Phase 2: entity resolution is "where most of the engineering
effort should go." ``resolve()`` is a pure function -- it must not mutate the
input store, and given the same input it must produce byte-identical output.
"""

import pydantic_ai.models as pydantic_ai_models
import pytest
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ariadne.graph_store import InMemoryGraphStore, dump_graph
from app.ariadne.resolution import (
    AMBIGUITY_FLOOR,
    FakeAdjudicator,
    PydanticAIAdjudicator,
    _cluster_nodes,
    resolve,
)
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from app.ariadne.validation import validate
from app.ariadne.vault import graph_counts


@pytest.fixture(autouse=True)
def _no_live_model_requests():
    previous = pydantic_ai_models.ALLOW_MODEL_REQUESTS
    pydantic_ai_models.ALLOW_MODEL_REQUESTS = False
    yield
    pydantic_ai_models.ALLOW_MODEL_REQUESTS = previous


def _step(node_id: str, name: str, evidence_ids: list[str] | None = None) -> Node:
    return Node(
        id=node_id,
        type=NodeType.STEP,
        properties={"name": name},
        evidence_ids=evidence_ids or [],
    )


def _evidence(node_id: str, source: str = "doc.txt") -> Node:
    return Node(id=node_id, type=NodeType.EVIDENCE, properties={"source": source})


def test_resolve_merges_nodes_with_fuzzy_matching_labels():
    store = InMemoryGraphStore()
    store.add_node(_step("z-step", "  open rma "))
    store.add_node(_step("a-step", "Open RMA"))

    resolved = resolve(store)

    process_steps = resolved.by_type(NodeType.STEP)
    assert len(process_steps) == 1
    assert process_steps[0].id == "a-step"


def test_resolve_does_not_merge_across_different_node_types():
    store = InMemoryGraphStore()
    store.add_node(_step("step-1", "Widget"))
    store.add_node(
        Node(id="sys-1", type=NodeType.SYSTEM, properties={"name": "Widget"})
    )

    resolved = resolve(store)

    assert len(resolved.by_type(NodeType.STEP)) == 1
    assert len(resolved.by_type(NodeType.SYSTEM)) == 1


def test_resolve_never_merges_evidence_nodes():
    store = InMemoryGraphStore()
    store.add_node(_evidence("ev-1", "same text"))
    store.add_node(_evidence("ev-2", "same text"))

    resolved = resolve(store)

    assert len(resolved.by_type(NodeType.EVIDENCE)) == 2


def test_resolve_unions_evidence_ids_deduped_preserving_order():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA", evidence_ids=["ev-1", "ev-2"]))
    store.add_node(_step("b-step", "open rma", evidence_ids=["ev-2", "ev-3"]))

    resolved = resolve(store)

    merged = resolved.get_node("a-step")
    assert merged.evidence_ids == ["ev-1", "ev-2", "ev-3"]


def test_resolve_merges_properties_first_non_empty_wins_and_records_aliases():
    store = InMemoryGraphStore()
    store.add_node(
        Node(
            id="b-step",
            type=NodeType.STEP,
            properties={"name": "open rma", "owner": "Alice"},
        )
    )
    store.add_node(
        Node(id="a-step", type=NodeType.STEP, properties={"name": "Open RMA"})
    )

    resolved = resolve(store)

    merged = resolved.get_node("a-step")
    assert merged.properties["name"] == "Open RMA"
    assert merged.properties["owner"] == "Alice"
    assert merged.properties["aliases"] == ["open rma"]


def test_resolve_rewrites_edges_to_canonical_ids_and_dedupes():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "open rma"))
    store.add_node(_step("c-step", "Inspect"))
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="a-step",
            target="c-step",
            evidence_ids=["ev-1"],
        )
    )
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="b-step",
            target="c-step",
            evidence_ids=["ev-2"],
        )
    )

    resolved = resolve(store)

    edges = resolved.by_type(EdgeType.THEN)
    assert len(edges) == 1
    edge = edges[0]
    assert edge.source == "a-step"
    assert edge.target == "c-step"
    assert edge.evidence_ids == ["ev-1", "ev-2"]


def test_resolve_does_not_mutate_input_store():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "open rma"))

    resolve(store)

    assert len(store.by_type(NodeType.STEP)) == 2


def test_resolve_is_deterministic(tmp_path):
    store = InMemoryGraphStore()
    store.add_node(_step("b-step", "open rma", evidence_ids=["ev-1"]))
    store.add_node(_step("a-step", "Open RMA", evidence_ids=["ev-2"]))
    store.add_node(_step("c-step", "Inspect", evidence_ids=["ev-1"]))
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="b-step",
            target="c-step",
            evidence_ids=["ev-1"],
        )
    )
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="a-step",
            target="c-step",
            evidence_ids=["ev-2"],
        )
    )

    path1 = tmp_path / "one.json"
    path2 = tmp_path / "two.json"
    dump_graph(resolve(store), path1)
    dump_graph(resolve(store), path2)

    assert path1.read_text() == path2.read_text()


def test_resolve_above_threshold_pair_never_consults_adjudicator():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "open rma"))

    class ExplodingAdjudicator:
        def same_entity(self, node_a: Node, node_b: Node) -> bool:
            raise AssertionError("adjudicator should not be consulted")

    resolved = resolve(store, adjudicator=ExplodingAdjudicator())

    assert len(resolved.by_type(NodeType.STEP)) == 1


def test_resolve_band_pair_merged_when_adjudicator_affirms():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Open Return"))
    adjudicator = FakeAdjudicator(affirm={frozenset({"a-step", "b-step"})})

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.STEP)) == 1


def test_resolve_band_pair_kept_separate_when_adjudicator_denies():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Open Return"))
    adjudicator = FakeAdjudicator(affirm=set())

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.STEP)) == 2


def test_resolve_band_pair_unmerged_when_no_adjudicator_given():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Open Return"))

    resolved = resolve(store)

    assert len(resolved.by_type(NodeType.STEP)) == 2


def test_resolve_output_passes_validation():
    # Two duplicate positions both leading to the same next step: before the
    # merge c-step has two parents, after it exactly one. Validation now
    # includes the tree invariants, so this asserts more than it used to.
    store = InMemoryGraphStore()
    store.add_node(_evidence("evidence-1"))
    store.add_node(_process("p-proc", "Handling a returned order"))
    store.add_node(_step("a-step", "Open RMA", evidence_ids=["evidence-1"]))
    store.add_node(_step("b-step", "open rma", evidence_ids=["evidence-1"]))
    store.add_node(_step("c-step", "Inspect", evidence_ids=["evidence-1"]))
    for source, target in (
        ("p-proc", "a-step"),
        ("p-proc", "b-step"),
        ("a-step", "c-step"),
        ("b-step", "c-step"),
    ):
        store.add_edge(
            Edge(
                type=EdgeType.THEN,
                source=source,
                target=target,
                evidence_ids=["evidence-1"],
            )
        )

    resolved = resolve(store)

    assert validate(resolved) == []


def test_pydanticai_adjudicator_true_verdict_merges_band_pair():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Open Return"))
    adjudicator = PydanticAIAdjudicator(
        model=TestModel(custom_output_args={"same_entity": True, "reason": "same"})
    )

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.STEP)) == 1


def test_pydanticai_adjudicator_false_verdict_keeps_band_pair_separate():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Open Return"))
    adjudicator = PydanticAIAdjudicator(
        model=TestModel(
            custom_output_args={"same_entity": False, "reason": "different"}
        )
    )

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.STEP)) == 2


def test_pydanticai_adjudicator_not_consulted_below_ambiguity_floor():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "Completely unrelated widget assembly"))
    calls: list = []

    def fn(messages, info: AgentInfo):
        calls.append(messages)
        raise AssertionError("adjudicator should not be consulted")

    adjudicator = PydanticAIAdjudicator(model=FunctionModel(fn))

    resolved = resolve(store, adjudicator=adjudicator)

    assert not calls
    assert len(resolved.by_type(NodeType.STEP)) == 2


def test_pydanticai_adjudicator_not_consulted_at_or_above_auto_merge_threshold():
    store = InMemoryGraphStore()
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("b-step", "open rma"))

    def fn(messages, info: AgentInfo):
        raise AssertionError("adjudicator should not be consulted")

    adjudicator = PydanticAIAdjudicator(model=FunctionModel(fn))

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.STEP)) == 1


def _process(node_id: str, name: str, evidence_ids: list[str] | None = None) -> Node:
    return Node(
        id=node_id,
        type=NodeType.PROCESS,
        properties={"name": name},
        evidence_ids=evidence_ids or [],
    )


def test_resolve_merges_the_same_process_named_differently_across_sources():
    # Two documents, one process, two namings -- the case 0030 exists for.
    store = InMemoryGraphStore()
    store.add_node(_process("doc-a-proc", "Returned order handling"))
    store.add_node(_process("doc-b-proc", "Returned order handling process"))

    resolved = resolve(store)

    processes = resolved.by_type(NodeType.PROCESS)
    assert len(processes) == 1
    assert processes[0].id == "doc-a-proc"


def test_resolve_merges_wording_apart_processes_when_adjudicator_affirms():
    # "RMA handling" vs "returned order process" is the same work under
    # different words: below the auto-merge threshold, so the adjudicator
    # decides rather than a Process-specific threshold.
    store = InMemoryGraphStore()
    store.add_node(_process("a-proc", "RMA handling"))
    store.add_node(_process("b-proc", "RMA handling process"))
    adjudicator = FakeAdjudicator(affirm={frozenset({"a-proc", "b-proc"})})

    resolved = resolve(store, adjudicator=adjudicator)

    assert len(resolved.by_type(NodeType.PROCESS)) == 1


def test_resolve_retargets_tree_edges_from_both_merged_processes():
    # Two extractions of the same process, each rooting its own steps. After
    # the merge every ``then`` edge hangs off the surviving root, and the
    # duplicate root-to-step edge folds into one carrying both evidence ids.
    store = InMemoryGraphStore()
    store.add_node(_process("a-proc", "Returned order handling"))
    store.add_node(_process("b-proc", "returned order handling"))
    store.add_node(_step("a-step", "Open RMA"))
    store.add_node(_step("c-step", "Inspect"))
    for evidence_id in ("ev-1", "ev-2", "ev-3"):
        store.add_node(_evidence(evidence_id, f"{evidence_id}.txt"))
    for process, step, evidence in (
        ("a-proc", "a-step", "ev-1"),
        ("b-proc", "a-step", "ev-2"),
        ("b-proc", "c-step", "ev-3"),
    ):
        store.add_edge(
            Edge(
                type=EdgeType.THEN,
                source=process,
                target=step,
                evidence_ids=[evidence],
            )
        )

    resolved = resolve(store)

    edges = resolved.by_type(EdgeType.THEN)
    assert {(e.source, e.target) for e in edges} == {
        ("a-proc", "a-step"),
        ("a-proc", "c-step"),
    }
    retargeted = [e for e in edges if e.target == "a-step"][0]
    assert retargeted.evidence_ids == ["ev-1", "ev-2"]
    assert validate(resolved) == []


def test_resolve_keeps_the_branch_outcome_on_a_merged_then_edge():
    # ``then`` properties are the only thing distinguishing two branches out
    # of one Decision; a merge that dropped them would silently erase which
    # branch is which.
    store = InMemoryGraphStore()
    store.add_node(_evidence("ev-1"))
    store.add_node(
        Node(
            id="d-decision",
            type=NodeType.DECISION,
            properties={"name": "Passes inspection?"},
            evidence_ids=["ev-1"],
        )
    )
    store.add_node(_step("z-step", "Record outcome", evidence_ids=["ev-1"]))
    store.add_node(_step("a-step", "record outcome", evidence_ids=["ev-1"]))
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="d-decision",
            target="z-step",
            properties={"outcome": "pass"},
            evidence_ids=["ev-1"],
        )
    )

    resolved = resolve(store)

    assert [e.properties for e in resolved.by_type(EdgeType.THEN)] == [
        {"outcome": "pass"}
    ]


def test_resolve_keeps_two_distinct_processes_sharing_a_role_and_a_system():
    # The case that matters most (0030): shared Role/System must collapse to
    # one node each without dragging the two processes together.
    store = InMemoryGraphStore()
    store.add_node(_process("a-proc", "Returned order handling"))
    store.add_node(_process("b-proc", "Supplier onboarding"))
    store.add_node(Node(id="a-role", type=NodeType.ROLE, properties={"name": "Ops"}))
    store.add_node(Node(id="b-role", type=NodeType.ROLE, properties={"name": "ops"}))
    store.add_node(Node(id="a-sys", type=NodeType.SYSTEM, properties={"name": "SAP"}))
    store.add_node(Node(id="b-sys", type=NodeType.SYSTEM, properties={"name": "sap"}))

    resolved = resolve(store)

    assert len(resolved.by_type(NodeType.PROCESS)) == 2
    assert len(resolved.by_type(NodeType.ROLE)) == 1
    assert len(resolved.by_type(NodeType.SYSTEM)) == 1


def test_merged_count_includes_merged_away_processes():
    store = InMemoryGraphStore()
    store.add_node(_process("a-proc", "Returned order handling"))
    store.add_node(_process("b-proc", "returned order handling"))

    before_nodes, _ = graph_counts(store)
    after_nodes, _ = graph_counts(resolve(store))

    assert before_nodes - after_nodes == 1


def test_ambiguity_floor_is_unchanged():
    assert AMBIGUITY_FLOOR == 0.55


def _unlabelled_step(node_id: str, properties: dict) -> Node:
    return Node(id=node_id, type=NodeType.STEP, properties=properties)


def test_resolve_never_merges_two_steps_that_both_lack_a_label():
    # Task 0038: a missing label is an absence of evidence for sameness, not
    # evidence of sameness. The live run collapsed 22 ProcessStep nodes into
    # one because empty-vs-empty labels scored a perfect match.
    store = InMemoryGraphStore()
    store.add_node(
        _unlabelled_step("a-step", {"description": "Customer calls the hotline"})
    )
    store.add_node(_unlabelled_step("b-step", {"performer": "warehouse clerk"}))

    resolved = resolve(store)

    steps = sorted(resolved.by_type(NodeType.STEP), key=lambda n: n.id)
    assert [node.id for node in steps] == ["a-step", "b-step"]
    # Properties must not have been union-merged across the two steps.
    assert steps[0].properties == {"description": "Customer calls the hotline"}
    assert steps[1].properties == {"performer": "warehouse clerk"}


def test_cluster_nodes_keeps_label_less_nodes_of_one_type_apart():
    # Union-find is what turns one bad pairwise score into total collapse, so
    # cover the transitive case explicitly: N label-less nodes of the same
    # type must produce N clusters.
    nodes = [
        _unlabelled_step(f"step-{index}", {"note": f"note {index}"})
        for index in range(5)
    ]

    clusters = _cluster_nodes(nodes)

    assert len(clusters) == 5
    assert all(len(cluster) == 1 for cluster in clusters)


def test_cluster_nodes_never_consults_the_adjudicator_for_label_less_nodes():
    # A label-less pair is clearly distinct, not ambiguous -- it must not even
    # reach an adjudicator that would say yes.
    nodes = [
        _unlabelled_step("a-step", {"note": "one"}),
        _unlabelled_step("b-step", {"note": "two"}),
    ]
    always_yes = FakeAdjudicator(affirm={frozenset({"a-step", "b-step"})})

    assert len(_cluster_nodes(nodes, always_yes)) == 2
