"""Domain model for the process graph: nodes, edges, and provenance.

The model is a **tree over a DAG** (``docs/process-model.md``):

* **Tree** -- ``Process``, ``Step``, ``Decision``. Control flow. A strict
  tree: exactly one parent, no cycles. Reingold-Tilford depends on that
  invariant, so ``validation.validate`` enforces it rather than hoping.
* **DAG** -- ``DataElement``, ``Activity``, ``Role``, ``System``. Data and
  resources, shared across the process. Multi-parent is the point.
* **Provenance** -- ``Evidence``, first-class as ever.

The two layers are joined only by ``Decision`` predicates referencing
``DataElement`` ids, so "what does this decision depend on" is computed
rather than inferred.

Provenance is first-class: every edge (other than an ``evidenced_by`` edge,
which *is* a provenance link) must carry at least one evidence reference.
This is the trust boundary described in CLAUDE.md -- no silent, ungrounded
facts get written into the graph.

Nodes and edges are plain dataclasses that round-trip losslessly to/from
``dict`` so they can be persisted (JSON store) and projected (markdown
vault) without a dedicated serialization layer.
"""

from dataclasses import dataclass, field
from enum import Enum


class NodeType(str, Enum):
    # Tree: control flow.
    PROCESS = "Process"
    STEP = "Step"
    DECISION = "Decision"
    # DAG: data and resources.
    DATA_ELEMENT = "DataElement"
    ACTIVITY = "Activity"
    ROLE = "Role"
    SYSTEM = "System"
    # Provenance.
    EVIDENCE = "Evidence"


class EdgeType(str, Enum):
    THEN = "then"
    INSTANCE_OF = "instance_of"
    READS = "reads"
    WRITES = "writes"
    PERFORMED_BY = "performed_by"
    USES = "uses"
    DERIVED_FROM = "derived_from"
    SOURCED_FROM = "sourced_from"
    EVIDENCED_BY = "evidenced_by"


NODE_TYPES = {t.value for t in NodeType}
EDGE_TYPES = {t.value for t in EdgeType}

#: Node types that make up the control-flow tree.
TREE_NODE_TYPES = {NodeType.PROCESS, NodeType.STEP, NodeType.DECISION}

# Edge types that are themselves provenance links, and are therefore exempt
# from the "must carry evidence" rule.
_EVIDENCE_EXEMPT_EDGE_TYPES = {EdgeType.EVIDENCED_BY}


@dataclass
class Node:
    """A node in the process graph.

    ``properties`` holds type-specific, non-trivial data (e.g. a ``Step``'s
    name/description, a ``Decision``'s predicate). ``evidence_ids`` references the
    ``Evidence`` nodes those properties were derived from.
    """

    id: str
    type: NodeType
    properties: dict = field(default_factory=dict)
    evidence_ids: list[str] = field(default_factory=list)


@dataclass
class Edge:
    """A typed, evidence-backed relationship between two nodes.

    ``properties`` holds edge-specific data. A ``then`` edge leaving a
    ``Decision`` carries the branch ``outcome`` and, for a deviation from the
    happy path, ``exceptional``; those are facts about the branch and have
    nowhere else to live.
    """

    type: EdgeType
    source: str
    target: str
    properties: dict = field(default_factory=dict)
    evidence_ids: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.type not in _EVIDENCE_EXEMPT_EDGE_TYPES and not self.evidence_ids:
            raise ValueError(
                f"edge of type {self.type!r} requires at least one evidence "
                "reference in evidence_ids (provenance is first-class)"
            )


def predicate_element_ids(predicate) -> list[str]:
    """Every ``DataElement`` id referenced by a predicate expression tree.

    The whole tree, not just its top level: nested ``and``/``or`` arms are
    where the interesting leaves live. Order of first appearance, deduplicated,
    so callers get a deterministic list.

    Lives here rather than in a consumer because the predicate is the model's
    only structural link between the tree and the DAG layer, and both
    ``validation`` and ``readiness`` have to read it the same way.
    """
    seen: dict[str, None] = {}
    stack = [predicate]
    while stack:
        current = stack.pop()
        if isinstance(current, dict):
            element = current.get("element")
            if isinstance(element, str):
                seen.setdefault(element)
                continue
            stack.extend(reversed(list(current.values())))
        elif isinstance(current, list):
            stack.extend(reversed(current))
    return list(seen)


def node_to_dict(node: Node) -> dict:
    return {
        "id": node.id,
        "type": node.type.value,
        "properties": node.properties,
        "evidence_ids": node.evidence_ids,
    }


def node_from_dict(data: dict) -> Node:
    return Node(
        id=data["id"],
        type=NodeType(data["type"]),
        properties=data.get("properties", {}),
        evidence_ids=data.get("evidence_ids", []),
    )


def edge_to_dict(edge: Edge) -> dict:
    return {
        "type": edge.type.value,
        "source": edge.source,
        "target": edge.target,
        "properties": edge.properties,
        "evidence_ids": edge.evidence_ids,
    }


def edge_from_dict(data: dict) -> Edge:
    return Edge(
        type=EdgeType(data["type"]),
        source=data["source"],
        target=data["target"],
        properties=data.get("properties", {}),
        evidence_ids=data.get("evidence_ids", []),
    )
