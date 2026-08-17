"""Automation readiness and data gaps, computed from structure alone.

``docs/process-model.md`` §6 is the specification. For each ``Decision``:
collect the ``DataElement``s its predicate references, walk ``derived_from``
and ``sourced_from`` transitively, and classify where each chain terminates.

============== ================================================
``system-backed``  Some chain terminates at a ``System``. Machine-readable today.
``human-only``     Terminates only at ``Role``s. Exists, but in someone's head.
``unsourced``      Terminates nowhere. A genuine data gap.
============== ================================================

A decision is **automatable** when every element it reads is
``system-backed``, and **blocked** otherwise.

The three-way split is the point. A two-way "sourced or not" test collapses
"we have this data" with "a human has this data", and that difference is the
entire question when deciding what can be automated.

Nothing computed here is ever written back into the graph. The graph says
what *is*; readiness says what *follows*. An ``automation_ready`` property on
a node would put an opinion behind the evidence boundary, where it would be
indistinguishable from an evidenced fact.

Pure and deterministic: no LLM, no network, no I/O.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.ariadne.graph_store import GraphStore
from app.ariadne.schema import EdgeType, NodeType, predicate_element_ids

SYSTEM_BACKED = "system-backed"
HUMAN_ONLY = "human-only"
UNSOURCED = "unsourced"

AUTOMATABLE = "automatable"
BLOCKED = "blocked"


@dataclass(frozen=True)
class ElementReadiness:
    """Where one ``DataElement``'s derivation chains terminate."""

    element_id: str
    element_class: str
    systems: tuple[str, ...] = ()
    roles: tuple[str, ...] = ()


@dataclass(frozen=True)
class DecisionReadiness:
    """One ``Decision``, the elements its predicate reads, and the verdict."""

    decision_id: str
    verdict: str
    elements: tuple[ElementReadiness, ...] = ()


@dataclass(frozen=True)
class ReadinessReport:
    decisions: tuple[DecisionReadiness, ...] = ()
    #: Every non-``system-backed`` element in the graph, whether or not a
    #: decision reads it. A gap nobody branches on is still a gap.
    gaps: tuple[ElementReadiness, ...] = ()


def _classifier(graph: GraphStore):
    """Build a per-graph ``classify(element_id) -> ElementReadiness``.

    The adjacency is read once from ``all_edges()`` rather than per element:
    against a remote store, ``neighbors`` per node is a round trip per node.
    """
    derived: dict[str, list[str]] = {}
    sourced: dict[str, list[str]] = {}
    for edge in graph.all_edges():
        if edge.type == EdgeType.DERIVED_FROM:
            derived.setdefault(edge.source, []).append(edge.target)
        elif edge.type == EdgeType.SOURCED_FROM:
            sourced.setdefault(edge.source, []).append(edge.target)

    def classify(element_id: str) -> ElementReadiness:
        # Depth-first with a visited set, so a cyclic derived_from chain
        # terminates rather than hanging. ``validate`` reports such a cycle,
        # but this module may be handed an unvalidated graph.
        systems: set[str] = set()
        roles: set[str] = set()
        visited = {element_id}
        frontier = [element_id]

        while frontier:
            for source_id in sourced.get(frontier[-1], ()):
                source = graph.get_node(source_id)
                if source is None:
                    continue
                if source.type == NodeType.SYSTEM:
                    systems.add(source_id)
                elif source.type == NodeType.ROLE:
                    roles.add(source_id)
            for parent_id in derived.get(frontier.pop(), ()):
                if parent_id not in visited:
                    visited.add(parent_id)
                    frontier.append(parent_id)

        if systems:
            element_class = SYSTEM_BACKED
        elif roles:
            element_class = HUMAN_ONLY
        else:
            element_class = UNSOURCED
        return ElementReadiness(
            element_id=element_id,
            element_class=element_class,
            systems=tuple(sorted(systems)),
            roles=tuple(sorted(roles)),
        )

    return classify


def readiness(graph: GraphStore) -> ReadinessReport:
    """Automation readiness per ``Decision``, plus every data gap in the graph."""
    classify = _classifier(graph)

    decisions = []
    for node in sorted(graph.by_type(NodeType.DECISION), key=lambda n: n.id):
        elements = tuple(
            classify(element_id)
            for element_id in predicate_element_ids(node.properties.get("predicate"))
        )
        verdict = (
            AUTOMATABLE
            if all(e.element_class == SYSTEM_BACKED for e in elements)
            else BLOCKED
        )
        decisions.append(
            DecisionReadiness(decision_id=node.id, verdict=verdict, elements=elements)
        )

    gaps = tuple(
        element
        for element in map(
            classify,
            sorted(node.id for node in graph.by_type(NodeType.DATA_ELEMENT)),
        )
        if element.element_class != SYSTEM_BACKED
    )

    return ReadinessReport(decisions=tuple(decisions), gaps=gaps)
