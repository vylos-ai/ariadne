import yaml

from app.ariadne.graph_store import InMemoryGraphStore
from app.ariadne.schema import Edge, EdgeType, Node, NodeType
from app.ariadne.vault import (
    append_log_entry,
    graph_counts,
    parse_vault_file,
    render_index,
    render_node,
    render_vault,
)


def _step(node_id: str, name: str) -> Node:
    return Node(
        id=node_id,
        type=NodeType.STEP,
        properties={"name": name},
        evidence_ids=["evidence-1"],
    )


def _role(node_id: str, name: str) -> Node:
    return Node(id=node_id, type=NodeType.ROLE, properties={"name": name})


def _build_store() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    store.add_node(_step("step-1", "Receive return request"))
    store.add_node(_step("step-2", "Inspect item"))
    store.add_node(_role("role-1", "Warehouse Clerk"))
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="step-1",
            target="step-2",
            evidence_ids=["evidence-1"],
        )
    )
    store.add_edge(
        Edge(
            type=EdgeType.PERFORMED_BY,
            source="step-1",
            target="role-1",
            evidence_ids=["evidence-1"],
        )
    )
    return store


def test_render_node_has_valid_yaml_frontmatter():
    store = _build_store()
    node = store.get_node("step-1")
    text = render_node(node, store)

    assert text.startswith("---\n")
    frontmatter_raw = text.split("---\n", 2)[1]
    frontmatter = yaml.safe_load(frontmatter_raw)

    assert frontmatter["id"] == "step-1"
    assert frontmatter["type"] == "Step"
    assert frontmatter["properties"] == {"name": "Receive return request"}
    assert frontmatter["evidence_ids"] == ["evidence-1"]


def test_render_node_groups_related_nodes_as_wiki_links_by_edge_type():
    store = _build_store()
    node = store.get_node("step-1")
    text = render_node(node, store)

    assert "## then" in text
    assert "[[step-2]]" in text
    assert "## performed_by" in text
    assert "[[role-1]]" in text
    # groups are alphabetically ordered by edge type (deterministic ordering)
    assert text.index("## performed_by") < text.index("## then")


def test_render_node_is_deterministic():
    store = _build_store()
    node = store.get_node("step-1")
    first = render_node(node, store)
    second = render_node(node, store)
    assert first == second


def test_render_vault_is_deterministic_across_runs(tmp_path):
    store = _build_store()

    dir_a = tmp_path / "vault_a"
    dir_b = tmp_path / "vault_b"
    render_vault(store, dir_a)
    render_vault(store, dir_b)

    files_a = sorted(dir_a.glob("*.md"))
    files_b = sorted(dir_b.glob("*.md"))
    assert [f.name for f in files_a] == [f.name for f in files_b]
    for fa, fb in zip(files_a, files_b, strict=True):
        assert fa.read_bytes() == fb.read_bytes()


def test_render_vault_writes_one_file_per_node(tmp_path):
    store = _build_store()
    vault_dir = tmp_path / "vault"
    render_vault(store, vault_dir)

    written = {f.stem for f in vault_dir.glob("*.md")} - {"index", "log"}
    assert written == {"step-1", "step-2", "role-1"}


def test_render_index_lists_every_node_grouped_by_type_with_counts():
    store = _build_store()
    text = render_index(store)

    assert "## Step (2)" in text
    assert "## Role (1)" in text
    assert "- [[step-1]] — Receive return request" in text
    assert "- [[role-1]] — Warehouse Clerk" in text
    assert "3 nodes" in text
    # empty node types are not listed
    assert "DataElement" not in text


def test_render_index_flags_ungrounded_nodes():
    # The only "needs attention" signal left: Exception nodes are gone, and a
    # deviation from the happy path is now an ``exceptional`` ``then`` edge,
    # which is a property of an edge and not of any node this index lists.
    store = _build_store()
    text = render_index(store)

    assert "### Exceptions" not in text
    # role-1 has no evidence_ids
    ungrounded_section = text.split("### Nodes without evidence (1)", 1)[1]
    assert "- [[role-1]] — Warehouse Clerk" in ungrounded_section.split("##", 1)[0]


def test_render_index_does_not_flag_evidence_nodes_as_ungrounded():
    store = _build_store()
    store.add_node(
        Node(
            id="evidence-1",
            type=NodeType.EVIDENCE,
            properties={"summary": "An interview transcript"},
        )
    )
    text = render_index(store)

    ungrounded_section = text.split("### Nodes without evidence (1)", 1)[1]
    assert "[[evidence-1]]" not in ungrounded_section.split("##", 1)[0]


def test_render_index_lists_process_nodes_with_their_name():
    store = _build_store()
    store.add_node(
        Node(
            id="process-returns",
            type=NodeType.PROCESS,
            properties={"name": "Handling a returned order"},
            evidence_ids=["evidence-1"],
        )
    )
    text = render_index(store)

    assert "## Process (1)" in text
    assert "- [[process-returns]] — Handling a returned order" in text


def test_process_node_page_lists_the_step_it_leads_to():
    # A step's process is the root of its tree ancestry: ``part_of`` is gone
    # because ``then`` already says it.
    store = _build_store()
    store.add_node(
        Node(
            id="process-returns",
            type=NodeType.PROCESS,
            properties={"name": "Handling a returned order"},
            evidence_ids=["evidence-1"],
        )
    )
    store.add_edge(
        Edge(
            type=EdgeType.THEN,
            source="process-returns",
            target="step-1",
            evidence_ids=["evidence-1"],
        )
    )

    text = render_node(store.get_node("process-returns"), store)

    assert "## then" in text
    assert "- [[step-1]]" in text


def test_render_index_is_deterministic():
    store = _build_store()
    assert render_index(store) == render_index(_build_store())


def test_render_vault_writes_index(tmp_path):
    store = _build_store()
    vault_dir = tmp_path / "vault"
    render_vault(store, vault_dir)

    assert (vault_dir / "index.md").read_text() == render_index(store)


def test_append_log_entry_uses_greppable_prefix(tmp_path):
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()

    append_log_entry(vault_dir, "2026-07-28", "extract", "3 sources -> 24 nodes")

    text = (vault_dir / "log.md").read_text()
    assert "## [2026-07-28] extract | 3 sources -> 24 nodes" in text


def test_append_log_entry_appends_without_truncating(tmp_path):
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()

    append_log_entry(vault_dir, "2026-07-28", "extract", "first")
    append_log_entry(vault_dir, "2026-07-29", "resolve", "second")

    headings = [
        line
        for line in (vault_dir / "log.md").read_text().splitlines()
        if line.startswith("## [")
    ]
    assert headings == [
        "## [2026-07-28] extract | first",
        "## [2026-07-29] resolve | second",
    ]


def test_render_vault_never_truncates_the_log(tmp_path):
    store = _build_store()
    vault_dir = tmp_path / "vault"
    render_vault(store, vault_dir)
    append_log_entry(vault_dir, "2026-07-28", "extract", "first")

    render_vault(store, vault_dir)

    assert "## [2026-07-28] extract | first" in (vault_dir / "log.md").read_text()


def test_graph_counts_returns_node_and_edge_totals():
    assert graph_counts(_build_store()) == (3, 2)


def test_parse_vault_file_recovers_frontmatter_and_links(tmp_path):
    store = _build_store()
    vault_dir = tmp_path / "vault"
    render_vault(store, vault_dir)

    parsed = parse_vault_file(vault_dir / "step-1.md")

    assert parsed["id"] == "step-1"
    assert parsed["type"] == "Step"
    assert parsed["properties"] == {"name": "Receive return request"}
    assert parsed["evidence_ids"] == ["evidence-1"]
    assert parsed["links"]["then"] == ["step-2"]
    assert parsed["links"]["performed_by"] == ["role-1"]
