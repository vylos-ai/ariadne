"""Projection layer: render the process graph to mermaid.

Per CLAUDE.md, diagrams are generated on demand from the graph -- never
stored as the primary artifact. This module only reads a ``GraphStore`` and
returns text; it never mutates the graph.

Two projections, because the model has two layers and they are not the same
picture (``docs/process-model.md`` §1):

* :func:`to_mermaid` draws the **tree**. ``then`` edges are the flow, a
  branch's ``outcome`` is the edge label, and an ``exceptional`` branch is
  drawn dotted so a deviation from the happy path cannot be mistaken for it.
  Nothing from the DAG layer appears: a flowchart carrying every ``Role``,
  ``System`` and ``DataElement`` is the hairball the re-model exists to
  escape.
* :func:`to_sequence` draws one ``Step``'s **I/O** across the DAG layer, with
  the ``Role`` performing it and the ``System``s and ``Role``s its data comes
  from and goes to as lifelines.

The renderer this replaces (deleted in task 0063) grouped steps into
``owned_by`` subgraphs and drew ``triggers`` edges. Neither edge type exists
any more, and grouping by role is now the sequence diagram's job, where a
lifeline says something a box around a subgraph never did: *when* each
participant is involved.
"""

from __future__ import annotations

import re

from app.ariadne.graph_store import GraphStore
from app.ariadne.labels import _node_label
from app.ariadne.schema import Edge, EdgeType, Node, NodeType

_INVALID_ID_CHARS = re.compile(r"[^A-Za-z0-9_]")

#: Tree node types, in the order their declarations are emitted.
_TREE_TYPES = (NodeType.PROCESS, NodeType.STEP, NodeType.DECISION)


def _sanitize_id(node_id: str) -> str:
    """Derive a mermaid-safe node id from a graph id."""
    sanitized = _INVALID_ID_CHARS.sub("_", node_id)
    if not sanitized or not (sanitized[0].isalpha() or sanitized[0] == "_"):
        sanitized = f"n_{sanitized}"
    return sanitized


def _label(node: Node) -> str:
    """A node's label, flattened and safe inside a double-quoted string."""
    value = _node_label(node) or node.id
    flattened = value.replace("\r\n", " ").replace("\r", " ").replace("\n", " ")
    return " ".join(flattened.replace('"', "'").split())


def _shape(node: Node) -> str:
    ref = _sanitize_id(node.id)
    quoted = f'"{_label(node)}"'
    if node.type == NodeType.DECISION:
        return f"{ref}{{{quoted}}}"
    if node.type == NodeType.PROCESS:
        return f"{ref}([{quoted}])"
    return f"{ref}[{quoted}]"


def to_mermaid(store: GraphStore) -> str:
    """Render the control-flow tree as a deterministic ``flowchart TD``."""
    nodes = sorted(
        (node for node_type in _TREE_TYPES for node in store.by_type(node_type)),
        key=lambda node: node.id,
    )
    tree_ids = {node.id for node in nodes}

    lines = ["flowchart TD"]
    lines.extend(f"  {_shape(node)}" for node in nodes)

    edges = sorted(
        (
            edge
            for edge in store.by_type(EdgeType.THEN)
            if edge.source in tree_ids and edge.target in tree_ids
        ),
        key=lambda edge: (edge.source, edge.target),
    )
    for edge in edges:
        source, target = _sanitize_id(edge.source), _sanitize_id(edge.target)
        outcome = edge.properties.get("outcome")
        if edge.properties.get("exceptional"):
            # Dotted, so a deviation reads as one at a glance. Mermaid has no
            # per-edge colour without a `linkStyle` index, and an index is
            # positional -- it would break the moment an edge is added.
            arrow = f'-. "{outcome}" .->' if outcome else "-.->"
        else:
            arrow = f'-->|"{outcome}"|' if outcome else "-->"
        lines.append(f"  {source} {arrow} {target}")

    return "\n".join(lines)


def _incident(store: GraphStore, edge_type: EdgeType, source: str) -> list[Edge]:
    return sorted(
        (edge for edge in store.by_type(edge_type) if edge.source == source),
        key=lambda edge: edge.target,
    )


def _participant(node: Node) -> str:
    return f'  participant {_sanitize_id(node.id)} as "{_label(node)}"'


def to_sequence(store: GraphStore, step_id: str) -> str:
    """Render one ``Step``'s data I/O as a mermaid ``sequenceDiagram``.

    Raises ``KeyError`` if ``step_id`` is not a ``Step``. A decision or a data
    element has no I/O to sequence, and returning an empty diagram would say
    "nothing happens here", which is a different and false claim.
    """
    step = store.get_node(step_id)
    if step is None or step.type != NodeType.STEP:
        raise KeyError(f"not a Step: {step_id!r}")

    performers = [
        store.get_node(edge.target)
        for edge in _incident(store, EdgeType.PERFORMED_BY, step_id)
    ]
    actor = next((node for node in performers if node is not None), None)

    def sources_of(element_id: str) -> list[Node]:
        """Where an element is held: the `sourced_from` termini, in id order."""
        found = [
            store.get_node(edge.target)
            for edge in _incident(store, EdgeType.SOURCED_FROM, element_id)
        ]
        return [
            node
            for node in found
            if node is not None and node.type in (NodeType.SYSTEM, NodeType.ROLE)
        ]

    reads = [
        (store.get_node(edge.target), sources_of(edge.target))
        for edge in _incident(store, EdgeType.READS, step_id)
    ]
    writes = [
        (store.get_node(edge.target), sources_of(edge.target))
        for edge in _incident(store, EdgeType.WRITES, step_id)
    ]
    used = [
        store.get_node(edge.target) for edge in _incident(store, EdgeType.USES, step_id)
    ]

    # Lifelines: the performer first -- it is the one every message touches --
    # then every system and role the data passes through, by id.
    lifelines: dict[str, Node] = {}
    if actor is not None:
        lifelines[actor.id] = actor
    for node in used:
        if node is not None and node.id not in lifelines:
            lifelines[node.id] = node
    for _, sources in reads + writes:
        for node in sources:
            if node.id not in lifelines:
                lifelines[node.id] = node

    lines = ["sequenceDiagram"]
    lines.extend(_participant(node) for node in lifelines.values())

    if actor is None:
        # Honest about the gap rather than drawing messages from nowhere.
        lines.append(f"  Note over {_sanitize_id(step.id)}: no performer recorded")
        return "\n".join(lines)

    here = _sanitize_id(actor.id)
    for direction, entries in (("read", reads), ("write", writes)):
        for element, sources in entries:
            if element is None:
                continue
            name = _label(element)
            if not sources:
                # A `DataElement` with no terminus at all is a genuine data
                # gap (§6, `unsourced`), and it is worth seeing in the picture.
                lines.append(f"  Note over {here}: {direction} {name} (unsourced)")
                continue
            for source in sources:
                other = _sanitize_id(source.id)
                lines.append(
                    f"  {other}->>{here}: read {name}"
                    if direction == "read"
                    else f"  {here}->>{other}: write {name}"
                )

    return "\n".join(lines)
