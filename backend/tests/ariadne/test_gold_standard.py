"""Phase 0 gold standard: the hand-authored reference graph for the
"how do we handle a returned order" process, in the tree/DAG model.

These tests don't test extraction -- they assert that the human-authored
fixture (task 0062) is well-formed: it loads cleanly, every edge carries
provenance back to a source document, and every node renders to the vault.
Structural conformance to the model lives in ``test_validation.py``, which
asserts the same fixture produces zero violations.
"""

from pathlib import Path

from app.ariadne.graph_store import InMemoryGraphStore, load_graph
from app.ariadne.schema import EdgeType, NodeType
from app.ariadne.vault import render_node, render_vault

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"


def _load_gold_store() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)
    return store


def test_source_documents_exist():
    docs = [p for p in FIXTURE_DIR.iterdir() if p.is_file() and p.suffix != ".json"]
    assert 2 <= len(docs) <= 3


def test_gold_tree_has_one_process_root_and_a_spine_of_steps():
    store = _load_gold_store()

    assert len(store.by_type(NodeType.PROCESS)) == 1
    assert store.by_type(NodeType.STEP)
    assert store.by_type(NodeType.DECISION)


def test_reconvergence_is_two_tree_positions_sharing_one_activity():
    """The load-bearing decision of the model (``process-model.md`` §5).

    A tree node is a *position* in the process, not an activity: the approved
    and denied branches both record the inspection outcome, and that is one
    ``Activity`` referenced twice rather than a join in the tree.
    """
    store = _load_gold_store()

    instance_of = store.by_type(EdgeType.INSTANCE_OF)
    activities = {edge.target for edge in instance_of}
    assert len(activities) == 1
    positions = {edge.source for edge in instance_of}
    assert len(positions) == 2
    for position in positions:
        assert store.get_node(position).type == NodeType.STEP


def test_every_edge_has_evidence():
    store = _load_gold_store()
    all_edges = store.all_edges()
    assert all_edges
    for edge in all_edges:
        assert edge.evidence_ids, f"edge {edge.type} {edge.source}->{edge.target}"


def test_branch_edges_out_of_a_decision_carry_distinct_outcomes():
    # Without ``Edge.properties`` there is nowhere to record which branch is
    # which, and the two branches become indistinguishable.
    store = _load_gold_store()

    for decision in store.by_type(NodeType.DECISION):
        branches = [
            edge for edge in store.by_type(EdgeType.THEN) if edge.source == decision.id
        ]
        outcomes = [edge.properties.get("outcome") for edge in branches]
        assert len(branches) > 1
        assert all(outcomes)
        assert len(set(outcomes)) == len(outcomes)


def test_evidence_nodes_reference_source_documents():
    store = _load_gold_store()
    evidence_nodes = store.by_type(NodeType.EVIDENCE)
    assert evidence_nodes
    source_files = {
        p.name for p in FIXTURE_DIR.iterdir() if p.is_file() and p.suffix != ".json"
    }
    for evidence in evidence_nodes:
        source = evidence.properties.get("source")
        assert source in source_files, f"evidence {evidence.id} has no valid source"


def test_gold_tree_renders_one_vault_file_per_node(tmp_path):
    store = _load_gold_store()
    out_dir = tmp_path / "vault"
    render_vault(store, out_dir)

    written = {f.stem for f in out_dir.glob("*.md")} - {"index", "log"}
    assert written == {node.id for node in store.all_nodes()}


def test_render_node_produces_nonempty_markdown_for_every_node():
    store = _load_gold_store()
    for node in store.all_nodes():
        assert render_node(node, store).startswith("---\n")
