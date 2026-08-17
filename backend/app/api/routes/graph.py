"""Read-only HTTP API over the process graph.

Replaces the Starlette app that used to live in ``app/ariadne/web.py``
(task 0042 stage 4). The response shapes are carried over unchanged.

The router takes an already-open ``GraphStore`` via ``GraphStoreDep`` and
never learns which backend it is -- the same discipline
``mcp_server.build_server(store)`` keeps. Read-only: no mutation endpoints.
Corrections-as-evidence is Phase 5 and needs the supersede/temporal model
designed first (see CLAUDE.md), so adding writes here would bake in the
wrong shape.
"""

from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from app.api.deps import GraphStoreDep
from app.ariadne.export import to_mermaid, to_sequence
from app.ariadne.labels import _node_label
from app.ariadne.query import NeighborFact, describe
from app.ariadne.schema import Node, NodeType, edge_to_dict

router = APIRouter(tags=["graph"])


class GraphNode(BaseModel):
    id: str
    type: str
    label: str
    properties: dict[str, Any]
    evidence_ids: list[str]
    is_evidence: bool


class GraphEdge(BaseModel):
    type: str
    source: str
    target: str
    # A ``then`` edge carries its branch ``outcome`` and ``exceptional`` flag
    # here; dropping them would make the two branches indistinguishable.
    properties: dict[str, Any]
    evidence_ids: list[str]


class GraphPublic(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    counts: dict[str, int]


class ProjectionPublic(BaseModel):
    """A rendered diagram. The graph is the source of truth; this is a view.

    Text rather than a file: every projection is generated on demand from a
    graph query (CLAUDE.md), so there is nothing to store and nothing to keep
    in sync.
    """

    format: str
    diagram: str


class NeighborFactPublic(BaseModel):
    edge_type: str
    direction: str
    neighbor_id: str
    neighbor_label: str
    evidence_ids: list[str]


class NodePublic(BaseModel):
    node: GraphNode
    facts: list[NeighborFactPublic]


class EvidencePublic(BaseModel):
    # Node.properties is deliberately schema-free (schema.py/CLAUDE.md):
    # pipeline-created evidence carries "text", LLM-extracted evidence may
    # carry "summary"/"subject"/"from"/etc. Narrowing this response to
    # hardcoded keys silently drops real content, so the model allows -- and
    # returns -- whatever else the node carries.
    model_config = ConfigDict(extra="allow")

    id: str


def _node_to_dict(node: Node) -> dict[str, Any]:
    return {
        "id": node.id,
        "type": node.type.value,
        "label": _node_label(node),
        "properties": node.properties,
        "evidence_ids": node.evidence_ids,
        "is_evidence": node.type == NodeType.EVIDENCE,
    }


def _fact_to_dict(fact: NeighborFact) -> dict[str, Any]:
    return {
        "edge_type": fact.edge.type.value,
        "direction": fact.direction,
        "neighbor_id": fact.neighbor.id,
        "neighbor_label": fact.neighbor_label,
        "evidence_ids": fact.evidence_ids,
    }


def _not_found(node_id: str) -> JSONResponse:
    return JSONResponse({"error": f"no such node: {node_id!r}"}, status_code=404)


@router.get("/graph", response_model=GraphPublic)
def read_graph(store: GraphStoreDep) -> Any:
    """Return every node and edge in the graph, plus per-type node counts."""
    nodes = store.all_nodes()
    counts: dict[str, int] = {}
    for node in nodes:
        counts[node.type.value] = counts.get(node.type.value, 0) + 1
    return {
        "nodes": [_node_to_dict(node) for node in nodes],
        "edges": [edge_to_dict(edge) for edge in store.all_edges()],
        "counts": counts,
    }


@router.get("/nodes/{node_id}", response_model=NodePublic)
def read_node(store: GraphStoreDep, node_id: str) -> Any:
    """Return one node with every fact (incident edge) it participates in."""
    node, facts = describe(store, node_id)
    if node is None:
        return _not_found(node_id)
    return {
        "node": _node_to_dict(node),
        "facts": [_fact_to_dict(fact) for fact in facts],
    }


@router.get("/projections/mermaid", response_model=ProjectionPublic)
def read_mermaid(store: GraphStoreDep) -> Any:
    """Render the control-flow tree as a mermaid flowchart."""
    return {"format": "mermaid", "diagram": to_mermaid(store)}


@router.get("/projections/sequence/{step_id}", response_model=ProjectionPublic)
def read_sequence(store: GraphStoreDep, step_id: str) -> Any:
    """Render one ``Step``'s data I/O as a mermaid sequence diagram."""
    try:
        diagram = to_sequence(store, step_id)
    except KeyError:
        return JSONResponse(
            {"error": f"not a Step: {step_id!r}"},
            status_code=404,
        )
    return {"format": "sequence", "diagram": diagram}


@router.get("/evidence/{node_id}", response_model=EvidencePublic)
def read_evidence(store: GraphStoreDep, node_id: str) -> Any:
    """Return a node's id plus all of its properties, verbatim."""
    node = store.get_node(node_id)
    if node is None:
        return _not_found(node_id)
    return {"id": node.id, **node.properties}
