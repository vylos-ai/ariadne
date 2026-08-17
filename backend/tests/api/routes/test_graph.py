"""Tests for the read-only graph API (task 0042 stage 4).

Ported from ``tests/ariadne/test_web.py``, which covered the Starlette app
this router replaces. The response shapes are unchanged; only the framework
and the ``/api/v1`` prefix are new.

Backend-neutrality is asserted by parametrizing over every location
``graph_store.open_store`` accepts -- a ``.json`` file
(``InMemoryGraphStore``) and a ``bolt://`` URI (``Neo4jGraphStore``) -- both
loaded from the same gold fixture. The router must behave identically
regardless of which ``GraphStore`` implementation it was handed, and must
never learn which one that is.
"""

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_graph_store
from app.api.main import api_router
from app.ariadne.graph_store import load_graph, open_store
from app.ariadne.schema import EDGE_TYPES, NODE_TYPES
from app.core.config import Settings, settings
from tests.neo4j_fixtures import connected_store, uri_from_env

FIXTURE_DIR = Path(__file__).parents[2] / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"
API = settings.API_V1_STR


def _gold_json_store(tmp_path):
    path = tmp_path / "graph.json"
    path.write_text(GOLD_TREE_PATH.read_text(encoding="utf-8"), encoding="utf-8")
    return open_store(path)


@pytest.fixture(params=["json", "neo4j"])
def client(request, tmp_path):
    # The router is exercised through the real ``api_router``, so registration
    # in app/api/main.py is part of what these tests cover. app.main itself is
    # not imported: it mounts the built frontend, which is a Vite artifact.
    if request.param == "json":
        store = _gold_json_store(tmp_path)
        teardown = None
    else:
        # Neo4j is a shared server: connected_store() hands back an empty one
        # and this clears it again afterwards, or the next test inherits a
        # gold graph it never loaded.
        store = connected_store()
        load_graph(store, GOLD_TREE_PATH)
        assert open_store(uri_from_env()).all_nodes()  # really reachable by URI
        teardown = store

    app = FastAPI()
    app.include_router(api_router, prefix=API)
    app.dependency_overrides[get_graph_store] = lambda: store
    yield TestClient(app)

    if teardown is not None:
        teardown.clear()
        teardown.close()


def test_get_graph_returns_nodes_edges_and_counts(client):
    response = client.get(f"{API}/graph")

    assert response.status_code == 200
    body = response.json()
    assert body["nodes"]
    assert body["edges"]
    assert "counts" in body
    assert sum(body["counts"].values()) == len(body["nodes"])

    evidence_nodes = [n for n in body["nodes"] if n["is_evidence"]]
    process_nodes = [n for n in body["nodes"] if not n["is_evidence"]]
    assert evidence_nodes
    assert process_nodes
    assert all(n["type"] == "Evidence" for n in evidence_nodes)


def test_get_graph_returns_the_complete_node_and_edge_set(client):
    # The graph view draws whatever this endpoint returns, so anything missing
    # here is invisible in the UI. Compare against the gold fixture itself
    # rather than re-deriving the expectation from the store.
    gold = json.loads(GOLD_TREE_PATH.read_text(encoding="utf-8"))
    body = client.get(f"{API}/graph").json()

    assert {n["id"] for n in body["nodes"]} == {n["id"] for n in gold["nodes"]}
    assert {(e["type"], e["source"], e["target"]) for e in body["edges"]} == {
        (e["type"], e["source"], e["target"]) for e in gold["edges"]
    }
    assert len(body["nodes"]) == len(gold["nodes"])
    assert len(body["edges"]) == len(gold["edges"])


def test_get_graph_covers_every_node_and_edge_type_in_the_gold_tree(client):
    # The raw view is the one place the whole graph is visible, both layers
    # of it: the DAG's Role/System/DataElement as well as the control-flow
    # tree. Nothing is filtered out on the way to the client.
    gold = json.loads(GOLD_TREE_PATH.read_text(encoding="utf-8"))
    gold_node_types = {n["type"] for n in gold["nodes"]}
    gold_edge_types = {e["type"] for e in gold["edges"]}
    assert gold_node_types <= NODE_TYPES
    assert gold_edge_types <= EDGE_TYPES
    # Guard the fixture itself: if it stops exercising both layers, this test
    # stops proving anything.
    assert {"Evidence", "Role", "System", "DataElement"} <= gold_node_types
    assert {"then", "derived_from", "sourced_from"} <= gold_edge_types

    body = client.get(f"{API}/graph").json()
    assert {n["type"] for n in body["nodes"]} == gold_node_types
    assert {e["type"] for e in body["edges"]} == gold_edge_types


def test_get_graph_nodes_and_edges_carry_evidence_ids(client):
    # Provenance is first-class (CLAUDE.md): the graph view flags evidence-less
    # nodes, which it can only do if every node/edge ships evidence_ids.
    body = client.get(f"{API}/graph").json()

    for node in body["nodes"]:
        assert isinstance(node["evidence_ids"], list), node["id"]
        assert node["label"]
    for edge in body["edges"]:
        assert isinstance(edge["evidence_ids"], list), edge
        assert isinstance(edge["properties"], dict), edge
        assert edge["source"] and edge["target"] and edge["type"]


def test_get_graph_carries_branch_outcomes_through_to_the_client(client):
    # A pydantic response model drops any field it doesn't declare, so an
    # undeclared ``properties`` would silently make the two branches out of a
    # Decision indistinguishable in the UI.
    gold = json.loads(GOLD_TREE_PATH.read_text(encoding="utf-8"))
    expected = {
        (e["source"], e["target"]): e["properties"]
        for e in gold["edges"]
        if e["properties"]
    }
    assert expected, "the fixture must exercise edge properties"

    body = client.get(f"{API}/graph").json()
    actual = {
        (e["source"], e["target"]): e["properties"]
        for e in body["edges"]
        if e["properties"]
    }
    assert actual == expected


def test_get_node_returns_node_with_facts(client):
    response = client.get(f"{API}/nodes/step-record-inspection-approved")

    assert response.status_code == 200
    body = response.json()
    assert body["node"]["id"] == "step-record-inspection-approved"
    assert body["facts"]
    for fact in body["facts"]:
        assert "edge_type" in fact
        assert "direction" in fact
        assert "neighbor_id" in fact
        assert "neighbor_label" in fact
        assert "evidence_ids" in fact


def test_get_node_unknown_id_returns_json_404(client):
    response = client.get(f"{API}/nodes/node-does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"] == "no such node: 'node-does-not-exist'"


def test_get_evidence_returns_text_and_source(client):
    response = client.get(f"{API}/evidence/evidence-interview-ops-lead")

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == "evidence-interview-ops-lead"
    assert "source" in body
    assert body["source"] == "interview_ops_lead.txt"


def test_get_evidence_returns_full_properties_when_no_text_key(client):
    # The gold fixture's Evidence nodes store their content under "summary",
    # not "text" -- Node.properties is deliberately schema-free (CLAUDE.md),
    # so the endpoint must not hardcode/narrow to two keys and silently drop
    # everything else. The trust loop dead-ends if it does.
    response = client.get(f"{API}/evidence/evidence-interview-ops-lead")

    assert response.status_code == 200
    body = response.json()
    assert "text" not in body or body["text"] is None
    assert "summary" in body
    assert "ops lead" in body["summary"].lower() or "marcus" in body["summary"].lower()


def test_get_evidence_returns_every_property_verbatim(client):
    # Stronger than the two checks above, and the reason this endpoint has no
    # narrow response model: whatever keys a node carries must all come back,
    # with their values untouched.
    gold = json.loads(GOLD_TREE_PATH.read_text(encoding="utf-8"))
    for node in gold["nodes"]:
        if node["type"] != "Evidence":
            continue
        body = client.get(f"{API}/evidence/{node['id']}").json()
        assert body == {"id": node["id"], **node["properties"]}


def test_get_evidence_unknown_id_returns_json_404(client):
    response = client.get(f"{API}/evidence/node-does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"] == "no such node: 'node-does-not-exist'"


def test_get_projection_renders_the_tree_as_mermaid(client):
    response = client.get(f"{API}/projections/mermaid")

    assert response.status_code == 200
    body = response.json()
    assert body["format"] == "mermaid"
    assert body["diagram"].startswith("flowchart TD")
    assert 'step_open_rma["Open RMA"]' in body["diagram"]


def test_get_projection_renders_one_steps_sequence(client):
    response = client.get(f"{API}/projections/sequence/step-create-replacement-order")

    assert response.status_code == 200
    body = response.json()
    assert body["format"] == "sequence"
    assert "role_ops->>system_order_mgmt: write Replacement order" in body["diagram"]


def test_get_projection_sequence_of_a_non_step_returns_json_404(client):
    response = client.get(f"{API}/projections/sequence/decision-customer-resolution")

    assert response.status_code == 404
    assert "decision-customer-resolution" in response.json()["error"]


def test_graph_routes_are_read_only(client):
    # Corrections-as-evidence is Phase 5 and needs the supersede/temporal model
    # designed first (CLAUDE.md), so a write endpoint here would bake in the
    # wrong shape. Assert none exists rather than trusting review to notice.
    paths = client.app.openapi()["paths"]
    graph_ops = {
        (path, method): op
        for path, operations in paths.items()
        for method, op in operations.items()
        if "graph" in op.get("tags", [])
    }
    assert {path for path, _ in graph_ops} == {
        f"{API}/graph",
        f"{API}/nodes/{{node_id}}",
        f"{API}/evidence/{{node_id}}",
        f"{API}/projections/mermaid",
        f"{API}/projections/sequence/{{step_id}}",
    }
    for path, method in graph_ops:
        assert method == "get", (path, method)


def test_graph_store_setting_defaults_to_a_local_bolt_uri():
    """The default has to be the Bolt URI, and the reason is Compose.

    ``compose.yml`` passes ``GRAPH_STORE=${GRAPH_STORE-bolt://neo4j:7687}``, so
    the containerised app only gets the service-name URI when the variable is
    *unset*. If ``.env.example`` pinned a value, every stack started from it
    would silently point at a file that isn't there -- so the value lives in
    this default (and, commented out, in ``.env.example``) rather than being
    set in two places that can disagree.
    """
    assert Settings.model_fields["GRAPH_STORE"].default == "bolt://localhost:7687"
