"""Markdown vault: deterministic graph -> markdown projection.

Every node materializes as one markdown file: YAML frontmatter carries the
structured properties + evidence refs, and the body lists related nodes as
``[[node-id]]`` wiki links grouped by edge type. The vault is a *projection*
of the graph, not the source of truth (see CLAUDE.md) -- ``parse_vault_file``
exists to recover a node dict for diffing against the graph, not to support
silent write-back.

Determinism matters: identical graphs must render to byte-identical files so
vault diffs are meaningful. That means sorted frontmatter keys, sorted edge
type groups, and sorted links within each group.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from app.ariadne.graph_store import GraphStore
from app.ariadne.labels import _node_label
from app.ariadne.schema import EdgeType, Node, NodeType

INDEX_FILENAME = "index.md"
LOG_FILENAME = "log.md"

_LINK_PATTERN = re.compile(r"^-\s*\[\[(?P<target>.+)\]\]\s*$")
_HEADING_PATTERN = re.compile(r"^##\s*(?P<edge_type>.+)\s*$")


def _related_links(node: Node, store: GraphStore) -> dict[str, list[str]]:
    """Return {edge_type_value: [other_node_id, ...]}, sorted for determinism."""
    groups: dict[str, set[str]] = {}
    for edge in store.neighbors(node.id):
        other = edge.target if edge.source == node.id else edge.source
        groups.setdefault(edge.type.value, set()).add(other)
    return {edge_type: sorted(targets) for edge_type, targets in sorted(groups.items())}


def render_node(node: Node, store: GraphStore) -> str:
    """Render a single node to deterministic markdown."""
    frontmatter = {
        "id": node.id,
        "type": node.type.value,
        "properties": node.properties,
        "evidence_ids": node.evidence_ids,
    }
    frontmatter_yaml = yaml.safe_dump(
        frontmatter, sort_keys=True, default_flow_style=False
    )

    lines = [f"# {node.id}", ""]
    for edge_type, targets in _related_links(node, store).items():
        lines.append(f"## {edge_type}")
        for target in targets:
            lines.append(f"- [[{target}]]")
        lines.append("")

    body = "\n".join(lines).rstrip() + "\n"
    return f"---\n{frontmatter_yaml}---\n\n{body}"


def _index_entry(node: Node) -> str:
    label = _node_label(node)
    return f"- [[{node.id}]] — {label}" if label else f"- [[{node.id}]]"


def render_index(store: GraphStore) -> str:
    """Render the vault entry point: every node, grouped by type, plus signals.

    Fully generated and deterministic, like node pages: identical graphs
    render byte-identical index files. The "needs attention" section surfaces
    the same two signals the web UI does -- ``Exception`` nodes (the deviations
    from the happy path) and nodes with no evidence backing them.
    """
    nodes = _sorted_nodes(store)
    lines = [
        "# Vault index",
        "",
        f"{len(nodes)} nodes across {len({node.type for node in nodes})} node types.",
        "",
        "## Needs attention",
        "",
    ]

    exceptions = [node for node in nodes if node.type == NodeType.EXCEPTION]
    lines.append(f"### Exceptions ({len(exceptions)})")
    lines.extend(_index_entry(node) for node in exceptions)
    lines.append("")

    # Evidence nodes are the root of provenance -- they don't cite anything
    # themselves, so an empty evidence_ids list there is expected, not a gap.
    ungrounded = [
        node
        for node in nodes
        if not node.evidence_ids and node.type != NodeType.EVIDENCE
    ]
    lines.append(f"### Nodes without evidence ({len(ungrounded)})")
    lines.extend(_index_entry(node) for node in ungrounded)
    lines.append("")

    for node_type in NodeType:
        of_type = [node for node in nodes if node.type == node_type]
        if not of_type:
            continue
        lines.append(f"## {node_type.value} ({len(of_type)})")
        lines.extend(_index_entry(node) for node in of_type)
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def append_log_entry(
    vault_dir: str | Path, timestamp: str, command: str, summary: str
) -> None:
    """Append one chronological entry to ``vault_dir/log.md``.

    Append-only: existing entries are never rewritten or truncated. The
    ``## [timestamp] command | summary`` prefix is deliberately greppable
    (``grep "^## \\[" log.md | tail -5``). ``timestamp`` is a parameter, not
    read from the clock here, so callers stay testable.
    """
    vault_dir = Path(vault_dir)
    vault_dir.mkdir(parents=True, exist_ok=True)
    log_path = vault_dir / LOG_FILENAME
    header = "" if log_path.exists() else "# Vault log\n\n"
    with log_path.open("a") as handle:
        handle.write(f"{header}## [{timestamp}] {command} | {summary}\n\n")


def graph_counts(store: GraphStore) -> tuple[int, int]:
    """Return ``(node_count, edge_count)`` for ``store``."""
    edge_count = sum(len(store.by_type(edge_type)) for edge_type in EdgeType)
    return len(_sorted_nodes(store)), edge_count


def render_vault(store: GraphStore, vault_dir: str | Path) -> None:
    """Render every node in ``store`` to one markdown file under ``vault_dir``.

    Also (re)generates ``index.md``. ``log.md`` is left untouched -- it is
    append-only history, written by ``append_log_entry``, not a projection.
    """
    vault_dir = Path(vault_dir)
    vault_dir.mkdir(parents=True, exist_ok=True)
    for node in _sorted_nodes(store):
        text = render_node(node, store)
        (vault_dir / f"{node.id}.md").write_text(text)
    (vault_dir / INDEX_FILENAME).write_text(render_index(store))


def _sorted_nodes(store: GraphStore) -> list[Node]:
    """Every node, ordered by id -- vault output must be stable to stay diffable."""
    return sorted(store.all_nodes(), key=lambda n: n.id)


def parse_vault_file(path: str | Path) -> dict:
    """Parse a rendered vault file back into a node dict + links, for diffing.

    This is intentionally one-directional (vault -> dict for comparison); the
    graph remains canonical and this is not used for silent write-back.
    """
    text = Path(path).read_text()
    _, frontmatter_raw, body = text.split("---\n", 2)
    frontmatter = yaml.safe_load(frontmatter_raw) or {}

    links: dict[str, list[str]] = {}
    current_edge_type: str | None = None
    for line in body.splitlines():
        heading_match = _HEADING_PATTERN.match(line)
        if heading_match:
            current_edge_type = heading_match.group("edge_type")
            links.setdefault(current_edge_type, [])
            continue
        link_match = _LINK_PATTERN.match(line)
        if link_match and current_edge_type is not None:
            links[current_edge_type].append(link_match.group("target"))

    frontmatter["links"] = links
    return frontmatter
