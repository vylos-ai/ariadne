"""Tests for the LLM extraction provider interface.

No test in this module makes a live network call: the Pydantic AI-backed
provider is always exercised against ``TestModel``/``FunctionModel`` test
doubles, with ``pydantic_ai.models.ALLOW_MODEL_REQUESTS`` forced off so an
accidental live call fails loudly instead of hitting the network.
"""

import pydantic_ai.models as pydantic_ai_models
import pytest
from pydantic import ValidationError
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ariadne.extraction import (
    _INSTRUCTIONS,
    ExtractedNode,
    ExtractionPayload,
    ExtractionResult,
    FakeExtractionProvider,
    PydanticAIExtractionProvider,
)
from app.ariadne.graph_store import InMemoryGraphStore
from app.ariadne.labels import _node_label
from app.ariadne.schema import EDGE_TYPES, NODE_TYPES, Edge, EdgeType, Node, NodeType
from app.ariadne.validation import validate


@pytest.fixture(autouse=True)
def _no_live_model_requests():
    previous = pydantic_ai_models.ALLOW_MODEL_REQUESTS
    pydantic_ai_models.ALLOW_MODEL_REQUESTS = False
    yield
    pydantic_ai_models.ALLOW_MODEL_REQUESTS = previous


def test_fake_provider_returns_schema_conforming_output_no_network():
    provider = FakeExtractionProvider()

    result = provider.extract("we receive the returned order and log it")

    assert isinstance(result, ExtractionResult)
    assert result.nodes, "expected at least one candidate node"
    assert result.edges, "expected at least one candidate edge"
    for node in result.nodes:
        assert isinstance(node, Node)
        assert node.type.value in NODE_TYPES
    for edge in result.edges:
        assert isinstance(edge, Edge)
        assert edge.type.value in EDGE_TYPES
        # provenance is first-class: every edge must be evidence-backed,
        # enforced by ariadne.schema.Edge itself.


def test_fake_provider_accepts_custom_canned_payload():
    payload = {
        "nodes": [
            {"id": "ev-1", "type": "Evidence", "properties": {"text": "quote"}},
            {
                "id": "role-1",
                "type": "Role",
                "properties": {"name": "AP Clerk"},
                "evidence_ids": ["ev-1"],
            },
        ],
        "edges": [
            {
                "type": "evidenced_by",
                "source": "role-1",
                "target": "ev-1",
                "evidence_ids": [],
            }
        ],
    }
    provider = FakeExtractionProvider(payload)

    result = provider.extract("anything")

    assert [n.id for n in result.nodes] == ["ev-1", "role-1"]
    assert result.edges[0].source == "role-1"


def test_extraction_payload_type_hints_are_plain_strings_not_enums():
    # Node/edge types must remain hints (per CLAUDE.md), not rigid
    # Literal/Enum constraints -- otherwise extraction gets forced into a
    # bad categorization instead of using the closest fit.
    node_fields = ExtractionPayload.model_fields["nodes"].annotation
    node_type_field = node_fields.__args__[0].model_fields["type"]
    edge_fields = ExtractionPayload.model_fields["edges"].annotation
    edge_type_field = edge_fields.__args__[0].model_fields["type"]

    assert node_type_field.annotation is str
    assert edge_type_field.annotation is str
    assert "Step" in node_type_field.description
    assert "then" in edge_type_field.description


def test_node_type_hint_advertises_process_to_the_model():
    # Process reaches the prompt for free via NODE_TYPES (0029) -- guard that,
    # so a future narrowing of the hint list can't silently drop it.
    node_fields = ExtractionPayload.model_fields["nodes"].annotation
    description = node_fields.__args__[0].model_fields["type"].description

    assert "Process" in description


def test_instructions_tell_the_model_how_to_name_and_attribute_processes():
    instructions = _INSTRUCTIONS.lower()

    assert "process" in instructions
    assert "'then' edges" in instructions
    # named by what the business calls it, and never invented
    assert "business" in instructions
    assert "invent" in instructions


def test_default_payload_is_a_valid_graph_under_the_tree_dag_model():
    # The canned payload is what every offline test of the pipeline sees, so
    # a payload that violates the model would quietly train the whole suite
    # on an invalid graph.
    result = FakeExtractionProvider().extract("anything")

    processes = [n for n in result.nodes if n.type is NodeType.PROCESS]
    assert len(processes) == 1
    assert processes[0].evidence_ids, "process node must be evidence-backed"

    then_edges = [e for e in result.edges if e.type is EdgeType.THEN]
    assert len(then_edges) == 1
    assert then_edges[0].source == processes[0].id
    assert then_edges[0].evidence_ids, "then must be evidence-backed like any edge"

    graph = InMemoryGraphStore()
    for node in result.nodes:
        graph.add_node(node)
    for edge in result.edges:
        graph.add_edge(edge)
    assert validate(graph) == []


def test_pydanticai_provider_parses_agent_output_into_schema_objects():
    payload_args = {
        "nodes": [
            {
                "id": "ev-1",
                "type": "Evidence",
                "name": "Returns note",
                "properties": {"text": "quote"},
            },
            {
                "id": "step-1",
                "type": "Step",
                "name": "Receive returned order",
                "evidence_ids": ["ev-1"],
            },
        ],
        "edges": [
            {
                "type": "evidenced_by",
                "source": "step-1",
                "target": "ev-1",
                "evidence_ids": [],
            }
        ],
    }
    provider = PydanticAIExtractionProvider(
        model=TestModel(custom_output_args=payload_args)
    )

    result = provider.extract("we receive the returned order")

    assert isinstance(result, ExtractionResult)
    assert [n.id for n in result.nodes] == ["ev-1", "step-1"]
    assert result.edges[0].type.value == "evidenced_by"


def test_pydanticai_provider_rejects_ungrounded_edge_via_schema_post_init():
    # The provenance trust boundary must survive the port: an edge with no
    # evidence and a non-evidenced_by type is rejected by schema.Edge, not
    # silently accepted.
    payload_args = {
        "nodes": [
            {
                "id": "step-1",
                "type": "Step",
                "name": "Receive returned order",
            }
        ],
        "edges": [
            {
                "type": "then",
                "source": "step-1",
                "target": "step-1",
                "evidence_ids": [],
            }
        ],
    }
    provider = PydanticAIExtractionProvider(
        model=TestModel(custom_output_args=payload_args)
    )

    with pytest.raises(ValueError, match="evidence"):
        provider.extract("some source text")


def test_pydanticai_provider_sends_source_text_and_real_instructions_to_model():
    # End-to-end check that the production agent (built by the real
    # constructor path, not a hand-assembled test agent) both forwards the
    # source text unmodified and actually configures the model with the
    # slug-id and evidence-per-edge rules -- not a parallel agent that could
    # silently diverge from what the CLI builds.
    captured: dict = {}

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        captured["messages"] = messages
        captured["info"] = info
        return ModelResponse(parts=[TextPart('{"nodes": [], "edges": []}')])

    provider = PydanticAIExtractionProvider(model=FunctionModel(fn))

    provider.extract("some source text about a returned order")

    prompt = captured["messages"][0].parts[0].content
    assert prompt == "some source text about a returned order"

    instructions = (captured["info"].instructions or "").lower()
    assert instructions, "expected non-empty instructions to reach the model"
    assert "slug" in instructions
    assert "evidence" in instructions


def test_extracted_node_requires_a_name_in_the_output_schema():
    # The label contract must live in the schema Pydantic AI validates
    # against, not only in the prose instructions (task 0039).
    name_field = ExtractedNode.model_fields["name"]

    assert name_field.annotation is str
    assert name_field.is_required(), "name must be required, not optional"
    assert "name" in (name_field.description or "").lower()

    with pytest.raises(ValidationError):
        ExtractedNode(id="step-1", type="ProcessStep")


def test_instructions_state_the_label_contract():
    instructions = _INSTRUCTIONS.lower()

    assert "short noun phrase" in instructions
    assert "summary" in instructions  # Evidence nodes are named by a summary
    assert "description" in instructions  # name is distinct from a description


def test_extracted_name_becomes_the_nodes_resolvable_label():
    payload_args = {
        "nodes": [
            {
                "id": "ev-1",
                "type": "Evidence",
                "name": "Ops lead interview",
                "properties": {"text": "quote"},
            },
            {
                "id": "step-1",
                "type": "Step",
                "name": "Inspect returned item",
                "properties": {"description": "a much longer sentence"},
                "evidence_ids": ["ev-1"],
            },
        ],
        "edges": [],
    }
    provider = PydanticAIExtractionProvider(
        model=TestModel(custom_output_args=payload_args)
    )

    result = provider.extract("we inspect the returned item")

    step = next(n for n in result.nodes if n.id == "step-1")
    assert step.properties["name"] == "Inspect returned item"
    assert step.properties["description"] == "a much longer sentence"
    assert _node_label(step) == "Inspect returned item"


def test_default_payload_labels_every_node():
    result = FakeExtractionProvider().extract("anything")

    for node in result.nodes:
        assert _node_label(node), f"{node.id} has no resolvable label"


def test_label_less_node_is_kept_unlabelled_and_reported_not_invented():
    # A provider can still return a node with no label -- ``properties`` is
    # deliberately schema-free, and the recorded/fake path does not go through
    # ``ExtractedNode``. The chosen behaviour: keep it (dropping loses an
    # evidence-backed claim), never synthesise a name from the id or the
    # description, and let ``validate`` surface it as ``missing_label``.
    payload = {
        "nodes": [
            {"id": "ev-1", "type": "Evidence", "properties": {"text": "quote"}},
            {
                "id": "inspect-returned-item",
                "type": "Step",
                "properties": {"description": "The clerk inspects the returned item."},
                "evidence_ids": ["ev-1"],
            },
        ],
        "edges": [],
    }

    result = FakeExtractionProvider(payload).extract("anything")

    step = next(n for n in result.nodes if n.id == "inspect-returned-item")
    assert _node_label(step) == "", "a label must never be synthesised"
    assert "name" not in step.properties

    graph = InMemoryGraphStore()
    for node in result.nodes:
        graph.add_node(node)
    violations = validate(graph)

    # Full equality, not a filter: the unlabelled step is also an orphan in
    # the tree (nothing chains to it), and both facts are worth stating.
    assert [(v.kind, v.subject) for v in violations] == [
        ("missing_label", "inspect-returned-item"),
        ("tree_parent", "inspect-returned-item"),
    ]


def test_pydanticai_provider_rejects_a_model_response_with_an_unnamed_node():
    # The other half of the chosen behaviour: on the LLM path the contract is
    # enforced by pydantic before anything reaches the graph, so an unnamed
    # node fails loudly rather than arriving label-less.
    payload_args = {
        "nodes": [{"id": "step-1", "type": "Step", "properties": {}}],
        "edges": [],
    }
    provider = PydanticAIExtractionProvider(
        model=TestModel(custom_output_args=payload_args)
    )

    with pytest.raises(UnexpectedModelBehavior):
        provider.extract("some source text")
