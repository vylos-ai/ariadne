"""LLM-backed extraction provider: source text -> candidate nodes/edges.

The ``ExtractionProvider`` interface takes free source text (an email, a
transcript excerpt, ...) and returns *candidate* graph elements -- nodes and
edges from the schema defined in :mod:`ariadne.schema`. The schema is passed
to the LLM as a *hint* in the tool's input schema description, not enforced
as a rigid constraint, so extraction isn't forced into an ill-fitting
category (see CLAUDE.md).

Every node/edge returned by a provider is built via
``ariadne.schema.node_from_dict``/``edge_from_dict``, so extraction output is
guaranteed to validate against the 0002 schema -- including the provenance
rule that non-``evidenced_by`` edges must carry at least one evidence id.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from pydantic import BaseModel, Field
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIChatModel

from app.ariadne.llm import build_model
from app.ariadne.schema import (
    EDGE_TYPES,
    NODE_TYPES,
    Edge,
    Node,
    edge_from_dict,
    node_from_dict,
)


class ExtractedNode(BaseModel):
    """A candidate node, as returned by the extraction agent.

    ``name`` is **required**, deliberately (task 0039). The first live run
    produced 22 ProcessStep nodes and not one carried a label: the model put
    ``description``/``performer``/``note`` in the schema-free ``properties``
    dict instead, which broke nothing it was asked to honour, because nothing
    asked. A node an agent cannot name is a node it cannot retrieve, cite or
    show, so the contract belongs where pydantic enforces it rather than in
    prose the model may or may not follow.

    The cost is understood and accepted: a hard requirement invites the model
    to invent a name for something it should not have extracted at all. That
    is the better failure -- an invented name is visible, reviewable and
    correctable, while a missing one silently degrades every downstream
    consumer. If a real model turns out to fail validation often, that is
    worth its own task and its own evidence, not a quiet widening of the
    schema here.

    Only the label is contracted. ``properties`` stays schema-free otherwise
    (CLAUDE.md), and ``name`` is folded into it by ``_payload_to_result``.
    """

    id: str = Field(
        description=(
            "Stable, lowercase slug id, e.g. 'receive-returned-order'. Reuse "
            "the same id for the same real-world entity across the text."
        )
    )
    type: str = Field(description=f"Hint, one of: {sorted(NODE_TYPES)}")
    name: str = Field(
        description=(
            "Required. Short human-readable name for this node: a noun "
            "phrase naming the thing ('Inspect returned item'), not a "
            "sentence and not a longer description. For an Evidence node, "
            "a short summary of the excerpt ('Ops lead interview, returns')."
        )
    )
    properties: dict = Field(default_factory=dict)
    evidence_ids: list[str] = Field(default_factory=list)


class ExtractedEdge(BaseModel):
    """A candidate edge, as returned by the extraction agent."""

    type: str = Field(description=f"Hint, one of: {sorted(EDGE_TYPES)}")
    source: str
    target: str
    evidence_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Every edge except 'evidenced_by' must reference at least one "
            "evidence id -- an edge with no evidence will be rejected."
        ),
    )


class ExtractionPayload(BaseModel):
    """Candidate process-graph nodes/edges extracted from source text."""

    nodes: list[ExtractedNode] = Field(default_factory=list)
    edges: list[ExtractedEdge] = Field(default_factory=list)


_INSTRUCTIONS = (
    "Extract candidate process-graph nodes and edges from the source text "
    "you are given. Node/edge types are hints, not rigid constraints -- use "
    "the closest fit rather than forcing a bad categorization.\n\n"
    "Node ids must be stable, lowercase slugs: reuse the same id every time "
    "the same real-world entity (step, role, system, document, ...) is "
    "referenced, so nodes can be linked across edges and across documents.\n\n"
    "Every node carries a 'name': a short noun phrase naming the thing, in "
    "the wording the source text uses -- 'Inspect returned item', 'Warehouse "
    "clerk', 'Credit note'. A name is not a sentence and not a description; "
    "if you also have longer prose about the node, put that in properties as "
    "'description' and keep the name short. For an Evidence node the name is "
    "a brief summary of the excerpt ('Ops lead interview, returns handling'). "
    "Never leave a node unnamed: an unnamed node cannot be cited, retrieved "
    "or shown to anyone.\n\n"
    "A 'Process' node is a named unit of business work with a recognisable "
    "start and end -- the thing colleagues would say they are 'doing' (e.g. "
    "handling a returned order, onboarding a supplier), not a single step "
    "and not a department. Name it the way the business names it, using the "
    "wording the source text uses; do not coin a tidier name of your own. "
    "Control flow is a tree: chain the steps and decisions you extract off "
    "the Process node with 'then' edges, so a step's process is the root of "
    "its ancestry. Each step or decision has exactly one incoming 'then' "
    "edge.\n\n"
    "Do not invent a process. If the text only mentions isolated steps and "
    "never indicates what larger piece of work they are part of, emit the "
    "steps with no Process node at all -- a missing process is far better "
    "than a wrong one, which groups unrelated work under a confident-looking "
    "heading.\n\n"
    "Provenance is first-class: every edge except 'evidenced_by' must "
    "reference at least one evidence id pointing at the Evidence node it "
    "was inferred from. Do not emit an edge you cannot ground in the text."
)


@dataclass
class ExtractionResult:
    """Candidate nodes/edges extracted from a piece of source text."""

    nodes: list[Node]
    edges: list[Edge]


class ExtractionProvider(Protocol):
    """Anything that can extract graph candidates from source text."""

    def extract(self, text: str) -> ExtractionResult: ...


def _fold_name_into_properties(node_data: dict) -> dict:
    """Move the contracted top-level ``name`` into ``properties['name']``.

    ``labels._node_label`` reads the label out of ``properties``, so the
    schema-level ``name`` has to land there to be usable. An explicit
    ``properties['name']`` wins, so a payload that already labels a node the
    old way is untouched.

    A node that *still* arrives with no label is kept, unlabelled (task 0039).
    Not every path runs through ``ExtractedNode`` -- recorded and canned
    payloads are plain dicts, and ``properties`` is schema-free by design --
    so this case is real and is handled on purpose rather than by accident:

    - It is **not dropped**: the node is an evidence-backed claim, and
      discarding it loses information a human could still label.
    - A label is **not synthesised** from the id or the description. A made-up
      name is a fact about the business that no evidence supports, and this
      graph's whole value is that it does not contain those.

    ``validation.validate`` reports it as a ``missing_label`` violation, which
    is where an unlabelled node becomes visible to a human.
    """
    name = str(node_data.get("name") or "").strip()
    if not name:
        return node_data
    properties = dict(node_data.get("properties", {}))
    if not properties.get("name"):
        properties["name"] = name
    return {**node_data, "properties": properties}


def _payload_to_result(payload: dict) -> ExtractionResult:
    """Build an ``ExtractionResult``, validating against the 0002 schema."""
    nodes = [
        node_from_dict(_fold_name_into_properties(n)) for n in payload.get("nodes", [])
    ]
    edges = [edge_from_dict(e) for e in payload.get("edges", [])]
    return ExtractionResult(nodes=nodes, edges=edges)


_DEFAULT_PAYLOAD = {
    "nodes": [
        {
            "id": "ev-1",
            "type": "Evidence",
            "name": "Returns note, order intake",
            "properties": {"text": "we receive the returned order and log it"},
        },
        {
            "id": "step-1",
            "type": "Step",
            "name": "Receive returned order",
            "evidence_ids": ["ev-1"],
        },
        {
            "id": "process-1",
            "type": "Process",
            "name": "Returned order handling",
            "evidence_ids": ["ev-1"],
        },
    ],
    "edges": [
        {
            "type": "evidenced_by",
            "source": "step-1",
            "target": "ev-1",
            "evidence_ids": [],
        },
        {
            "type": "then",
            "source": "process-1",
            "target": "step-1",
            "evidence_ids": ["ev-1"],
        },
    ],
}


class FakeExtractionProvider:
    """Offline stand-in for tests: returns canned, schema-conforming output.

    Makes no network calls. Defaults to a small built-in example; pass
    ``payload`` (in the same shape the real provider's tool would return) to
    customize what a given test sees.
    """

    def __init__(self, payload: dict | None = None) -> None:
        self._payload = payload if payload is not None else _DEFAULT_PAYLOAD

    def extract(self, text: str) -> ExtractionResult:
        del text  # canned output does not depend on input
        return _payload_to_result(self._payload)


class PydanticAIExtractionProvider:
    """Real provider: wraps a Pydantic AI ``Agent`` behind ``ExtractionProvider``.

    Provider-agnostic -- the underlying model is whatever ``build_model()``
    (see ``ariadne.llm``) resolves from configuration, so swapping LLM
    vendors is an environment-variable change, not a code change. Structured
    output is enforced by pydantic (``ExtractionPayload``); a Pydantic AI
    test double (``TestModel``/``FunctionModel``) can be passed directly as
    ``model=`` in tests to guarantee no live API calls are made -- they are
    themselves model objects, so no separate constructor seam is needed.
    """

    def __init__(self, model: str | OpenAIChatModel | None = None) -> None:
        self.agent = Agent(
            model if model is not None else build_model(),
            output_type=ExtractionPayload,
            instructions=_INSTRUCTIONS,
        )

    def extract(self, text: str) -> ExtractionResult:
        result = self.agent.run_sync(text)
        return _payload_to_result(result.output.model_dump())
