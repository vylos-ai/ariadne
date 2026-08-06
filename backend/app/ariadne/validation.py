"""Provenance validator: the trust-boundary gate described in CLAUDE.md.

``Edge.__post_init__`` already refuses to construct a non-exempt edge with
no evidence at all, so this module focuses on what construction can't catch
once nodes/edges exist together in a graph: evidence references that don't
resolve to any node, evidence references that resolve to a node that isn't
an ``Evidence`` node, and non-``Evidence`` nodes carrying no resolvable
label at all.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.ariadne.graph_store import GraphStore
from app.ariadne.labels import _LABEL_KEYS, _node_label
from app.ariadne.schema import EdgeType, NodeType

_EVIDENCE_EXEMPT_EDGE_TYPES = {EdgeType.EVIDENCED_BY}

# Node types that may be scoped to a Process via ``part_of``. Role, System,
# DataObject and Policy are deliberately left out: they are shared across
# processes, and that cross-process reach is a fact worth seeing rather than a
# modelling error. Evidence is never part of a process.
_PART_OF_SOURCE_TYPES = {
    NodeType.PROCESS_STEP,
    NodeType.DECISION,
    NodeType.EXCEPTION,
}


@dataclass
class Violation:
    """A single provenance rule violation, ready to be printed."""

    kind: str
    subject: str
    message: str

    def __str__(self) -> str:
        return f"[{self.kind}] {self.subject}: {self.message}"


def _check_evidence_ids(
    graph: GraphStore, evidence_ids: list[str], subject: str
) -> list[Violation]:
    violations = []
    for evidence_id in evidence_ids:
        evidence_node = graph.get_node(evidence_id)
        if evidence_node is None:
            violations.append(
                Violation(
                    kind="dangling_evidence",
                    subject=subject,
                    message=(
                        f"evidence id {evidence_id!r} does not resolve to any "
                        "node in the graph"
                    ),
                )
            )
        elif evidence_node.type != NodeType.EVIDENCE:
            violations.append(
                Violation(
                    kind="evidence_wrong_type",
                    subject=subject,
                    message=(
                        f"evidence id {evidence_id!r} resolves to a "
                        f"{evidence_node.type.value} node, not an Evidence node"
                    ),
                )
            )
    return violations


def _check_label(node) -> list[Violation]:
    """A node with no resolvable label cannot be named anywhere.

    Not a merge concern (0038 fixed that in ``labels``) but a provenance and
    usability one: such a node has no caption in the vault, the UI or a query
    result. Reported, never raised -- a partially labelled graph is a normal
    intermediate state (task 0036).
    """
    if node.type == NodeType.EVIDENCE or _node_label(node):
        return []
    return [
        Violation(
            kind="missing_label",
            subject=node.id,
            message=(
                f"{node.type.value} node has no resolvable label; expected one "
                f"of {', '.join(_LABEL_KEYS)} in its properties"
            ),
        )
    ]


def _check_part_of(graph: GraphStore, edge, subject: str) -> list[Violation]:
    """A ``part_of`` edge must run from a step/decision/exception to a Process.

    A node may be ``part_of`` more than one Process -- genuinely shared steps
    exist, and forcing a choice loses information -- so multiplicity is not
    checked here.
    """
    violations = []
    source = graph.get_node(edge.source)
    if source is not None and source.type not in _PART_OF_SOURCE_TYPES:
        violations.append(
            Violation(
                kind="part_of_bad_source",
                subject=subject,
                message=(
                    f"part_of source {edge.source!r} is a {source.type.value} "
                    "node; only ProcessStep/Decision/Exception nodes belong "
                    "to a Process"
                ),
            )
        )
    target = graph.get_node(edge.target)
    if target is not None and target.type != NodeType.PROCESS:
        violations.append(
            Violation(
                kind="part_of_bad_target",
                subject=subject,
                message=(
                    f"part_of target {edge.target!r} is a {target.type.value} "
                    "node, not a Process node"
                ),
            )
        )
    return violations


def validate(graph: GraphStore) -> list[Violation]:
    """Check every edge and every node's evidence references for provenance
    violations. Returns the full list of violations found (not just the
    first), so they can all be surfaced to a human at once.
    """
    violations: list[Violation] = []

    for node in graph.all_nodes():
        violations.extend(_check_evidence_ids(graph, node.evidence_ids, node.id))
        violations.extend(_check_label(node))

    for edge in graph.all_edges():
        subject = f"{edge.type.value} edge {edge.source} -> {edge.target}"
        if edge.type not in _EVIDENCE_EXEMPT_EDGE_TYPES and not edge.evidence_ids:
            violations.append(
                Violation(
                    kind="missing_evidence",
                    subject=subject,
                    message="edge carries no evidence references",
                )
            )
        violations.extend(_check_evidence_ids(graph, edge.evidence_ids, subject))
        if edge.type == EdgeType.PART_OF:
            violations.extend(_check_part_of(graph, edge, subject))

    return violations
