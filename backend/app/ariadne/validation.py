"""Validator: the trust boundary, plus the tree/DAG structural invariants.

``Edge.__post_init__`` already refuses to construct a non-exempt edge with
no evidence at all, so the provenance half of this module covers what
construction can't catch once nodes and edges exist together in a graph:
evidence references that don't resolve to any node, evidence references that
resolve to a node that isn't an ``Evidence`` node, and non-``Evidence`` nodes
carrying no resolvable label at all.

The structural half enforces ``docs/process-model.md``: control flow is a
strict tree (exactly one parent, no cycles), data derivation is an acyclic
DAG over ``DataElement`` nodes terminating at a ``Role`` or a ``System``, and
every ``Decision`` carries a predicate whose leaves name real data elements.
The tree invariant is not cosmetic -- Reingold-Tilford is exact only on a
tree, so it is checked rather than assumed.

Everything here **reports and never raises** (task 0038): a partial graph is
a normal intermediate state, and a validator that refuses to look at one is
useless exactly when it is needed.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.ariadne.graph_store import GraphStore
from app.ariadne.labels import _LABEL_KEYS, _node_label
from app.ariadne.schema import (
    TREE_NODE_TYPES,
    Edge,
    EdgeType,
    Node,
    NodeType,
    predicate_element_ids,
)

_EVIDENCE_EXEMPT_EDGE_TYPES = {EdgeType.EVIDENCED_BY}

#: A derivation chain terminates at one of these -- the terminus is what the
#: automation-readiness computation classifies (``docs/process-model.md`` §6).
_SOURCE_NODE_TYPES = {NodeType.ROLE, NodeType.SYSTEM}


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


def _edge_subject(edge: Edge) -> str:
    return f"{edge.type.value} edge {edge.source} -> {edge.target}"


def _type_name(node: Node | None) -> str:
    return node.type.value if node is not None else "missing"


def _check_tree_parents(graph: GraphStore, then_edges: list[Edge]) -> list[Violation]:
    """Every ``Step``/``Decision`` has exactly one parent; a ``Process`` none.

    The ``Process`` is the tree root: it is what a step's ancestry resolves
    to, which is why ``part_of`` no longer exists.
    """
    parents: dict[str, int] = {}
    for edge in then_edges:
        parents[edge.target] = parents.get(edge.target, 0) + 1

    violations = []
    for node in graph.all_nodes():
        if node.type not in TREE_NODE_TYPES:
            continue
        count = parents.get(node.id, 0)
        expected = 0 if node.type == NodeType.PROCESS else 1
        if count == expected:
            continue
        violations.append(
            Violation(
                kind="tree_parent",
                subject=node.id,
                message=(
                    f"{node.type.value} node has {count} incoming then edge(s), "
                    f"expected {expected}: control flow is a strict tree"
                ),
            )
        )
    return violations


def _check_endpoint_types(
    graph: GraphStore,
    edge: Edge,
    allowed: set[NodeType],
    kind: str,
    ends: tuple[str, ...] = ("source", "target"),
) -> list[Violation]:
    violations = []
    for end in ends:
        node = graph.get_node(getattr(edge, end))
        if node is not None and node.type in allowed:
            continue
        violations.append(
            Violation(
                kind=kind,
                subject=_edge_subject(edge),
                message=(
                    f"{edge.type.value} {end} {getattr(edge, end)!r} is a "
                    f"{_type_name(node)} node; expected one of "
                    f"{', '.join(sorted(t.value for t in allowed))}"
                ),
            )
        )
    return violations


def _check_acyclic(edges: list[Edge], kind: str) -> list[Violation]:
    """Report each edge that closes a cycle, by iterative depth-first search.

    Iterative rather than recursive: a deep chain in a real graph must not
    trade a reported violation for a RecursionError.
    """
    adjacency: dict[str, list[Edge]] = {}
    for edge in edges:
        adjacency.setdefault(edge.source, []).append(edge)

    visited: set[str] = set()
    on_stack: set[str] = set()
    violations = []

    for root in list(adjacency):
        if root in visited:
            continue
        # (node_id, iterator over its outgoing edges)
        stack: list[tuple[str, list[Edge]]] = [(root, list(adjacency.get(root, [])))]
        visited.add(root)
        on_stack.add(root)
        while stack:
            node_id, pending = stack[-1]
            if not pending:
                stack.pop()
                on_stack.discard(node_id)
                continue
            edge = pending.pop(0)
            if edge.target in on_stack:
                violations.append(
                    Violation(
                        kind=kind,
                        subject=_edge_subject(edge),
                        message=(
                            f"{edge.type.value} edge closes a cycle back to "
                            f"{edge.target!r}"
                        ),
                    )
                )
                continue
            if edge.target in visited:
                continue
            visited.add(edge.target)
            on_stack.add(edge.target)
            stack.append((edge.target, list(adjacency.get(edge.target, []))))
    return violations


def _check_predicate(graph: GraphStore, node: Node) -> list[Violation]:
    """A ``Decision`` states its condition as a predicate over data elements.

    The predicate is the only structural link between the tree and the DAG,
    so a ``Decision`` without one severs the two layers. It is never
    synthesised: a fabricated predicate is a claim about the business that no
    evidence supports (``docs/process-model.md`` §4).
    """
    predicate = node.properties.get("predicate")
    if not predicate:
        return [
            Violation(
                kind="decision_predicate",
                subject=node.id,
                message=(
                    "Decision node carries no predicate; a decision that names "
                    "no data elements is unconnected to the data layer"
                ),
            )
        ]

    violations = []
    for element_id in predicate_element_ids(predicate):
        element = graph.get_node(element_id)
        if element is not None and element.type == NodeType.DATA_ELEMENT:
            continue
        violations.append(
            Violation(
                kind="decision_predicate",
                subject=node.id,
                message=(
                    f"predicate references {element_id!r}, which is a "
                    f"{_type_name(element)} node, not a DataElement"
                ),
            )
        )
    return violations


def validate(graph: GraphStore) -> list[Violation]:
    """Every provenance and structural violation in ``graph``.

    Returns the full list rather than the first, so a human can be shown
    everything that is wrong in one pass.
    """
    violations: list[Violation] = []
    edges = graph.all_edges()
    by_type: dict[EdgeType, list[Edge]] = {}
    for edge in edges:
        by_type.setdefault(edge.type, []).append(edge)

    for node in graph.all_nodes():
        violations.extend(_check_evidence_ids(graph, node.evidence_ids, node.id))
        violations.extend(_check_label(node))
        if node.type == NodeType.DECISION:
            violations.extend(_check_predicate(graph, node))

    violations.extend(_check_tree_parents(graph, by_type.get(EdgeType.THEN, [])))

    for edge in edges:
        subject = _edge_subject(edge)
        if edge.type not in _EVIDENCE_EXEMPT_EDGE_TYPES and not edge.evidence_ids:
            violations.append(
                Violation(
                    kind="missing_evidence",
                    subject=subject,
                    message="edge carries no evidence references",
                )
            )
        violations.extend(_check_evidence_ids(graph, edge.evidence_ids, subject))

        if edge.type == EdgeType.THEN:
            violations.extend(
                _check_endpoint_types(graph, edge, TREE_NODE_TYPES, "then_bad_endpoint")
            )
        elif edge.type == EdgeType.DERIVED_FROM:
            violations.extend(
                _check_endpoint_types(
                    graph,
                    edge,
                    {NodeType.DATA_ELEMENT},
                    "derived_from_bad_endpoint",
                )
            )
        elif edge.type == EdgeType.SOURCED_FROM:
            violations.extend(
                _check_endpoint_types(
                    graph,
                    edge,
                    _SOURCE_NODE_TYPES,
                    "sourced_from_bad_target",
                    ends=("target",),
                )
            )

    violations.extend(_check_acyclic(by_type.get(EdgeType.THEN, []), "then_cycle"))
    violations.extend(
        _check_acyclic(by_type.get(EdgeType.DERIVED_FROM, []), "derived_from_cycle")
    )

    return violations
