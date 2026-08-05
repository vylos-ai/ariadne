"""Tests for the read-only web API (task 0025).

Backend-neutrality is asserted by parametrizing over every suffix
``graph_store.open_store`` accepts -- ``.json`` (``InMemoryGraphStore``) and
``.db``/``.sqlite`` (``SqliteGraphStore``) -- all loaded from the same gold
fixture. The app must behave identically regardless of which ``GraphStore``
implementation it was built with.
"""

import json
import re
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from ariadne.graph_store import InMemoryGraphStore, load_graph, open_store
from ariadne.schema import EDGE_TYPES, NODE_TYPES
from ariadne.sqlite_store import SqliteGraphStore
from ariadne.web import build_app

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_GRAPH_PATH = FIXTURE_DIR / "gold_graph.json"


def _gold_memory_store() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    load_graph(store, GOLD_GRAPH_PATH)
    return store


def _gold_store(tmp_path, suffix: str):
    """Open a store at ``graph{suffix}`` in ``tmp_path``, loaded with the gold graph."""
    path = tmp_path / f"graph{suffix}"
    if suffix == ".json":
        path.write_text(GOLD_GRAPH_PATH.read_text(encoding="utf-8"), encoding="utf-8")
        return open_store(path)

    memory = _gold_memory_store()
    store = open_store(path)
    assert isinstance(store, SqliteGraphStore)
    for node in memory._nodes.values():
        store.add_node(node)
    for edge in memory._edges:
        store.add_edge(edge)
    return store


@pytest.fixture(params=[".json", ".db", ".sqlite"])
def client(request, tmp_path):
    store = _gold_store(tmp_path, request.param)
    app = build_app(store)
    return TestClient(app)


def test_get_graph_returns_nodes_edges_and_counts(client):
    response = client.get("/api/graph")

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
    # The raw graph view (task 0027) draws whatever this endpoint returns, so
    # anything missing here is invisible in the UI. Compare against the gold
    # fixture itself rather than re-deriving the expectation from the store.
    gold = json.loads(GOLD_GRAPH_PATH.read_text(encoding="utf-8"))
    body = client.get("/api/graph").json()

    assert {n["id"] for n in body["nodes"]} == {n["id"] for n in gold["nodes"]}
    assert {(e["type"], e["source"], e["target"]) for e in body["edges"]} == {
        (e["type"], e["source"], e["target"]) for e in gold["edges"]
    }
    assert len(body["nodes"]) == len(gold["nodes"])
    assert len(body["edges"]) == len(gold["edges"])


def test_get_graph_covers_every_node_and_edge_type_in_the_gold_graph(client):
    # to_mermaid deliberately projects only process content, dropping Policy,
    # Evidence, depends_on and escalates_to. The API must not: the raw view
    # exists precisely to show the four node types and two edge types the
    # process-flow projection hides.
    gold = json.loads(GOLD_GRAPH_PATH.read_text(encoding="utf-8"))
    gold_node_types = {n["type"] for n in gold["nodes"]}
    gold_edge_types = {e["type"] for e in gold["edges"]}
    assert gold_node_types <= NODE_TYPES
    assert gold_edge_types <= EDGE_TYPES
    # Guard the fixture itself: if it stops exercising the hidden-by-mermaid
    # types, this test stops proving anything.
    assert {"Policy", "Evidence", "Role", "System"} <= gold_node_types
    assert {"depends_on", "escalates_to"} <= gold_edge_types

    body = client.get("/api/graph").json()
    assert {n["type"] for n in body["nodes"]} == gold_node_types
    assert {e["type"] for e in body["edges"]} == gold_edge_types


def test_get_graph_nodes_and_edges_carry_evidence_ids(client):
    # Provenance is first-class (CLAUDE.md): the raw view flags evidence-less
    # nodes, which it can only do if every node/edge ships evidence_ids.
    body = client.get("/api/graph").json()

    for node in body["nodes"]:
        assert isinstance(node["evidence_ids"], list), node["id"]
        assert node["label"]
    for edge in body["edges"]:
        assert isinstance(edge["evidence_ids"], list), edge
        assert edge["source"] and edge["target"] and edge["type"]


def test_get_node_returns_node_with_facts(client):
    response = client.get("/api/nodes/step-inspect-item")

    assert response.status_code == 200
    body = response.json()
    assert body["node"]["id"] == "step-inspect-item"
    assert body["facts"]
    for fact in body["facts"]:
        assert "edge_type" in fact
        assert "direction" in fact
        assert "neighbor_id" in fact
        assert "neighbor_label" in fact
        assert "evidence_ids" in fact


def test_get_node_unknown_id_returns_json_404(client):
    response = client.get("/api/nodes/node-does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"]


def test_get_evidence_returns_text_and_source(client):
    response = client.get("/api/evidence/evidence-interview-ops-lead")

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
    response = client.get("/api/evidence/evidence-interview-ops-lead")

    assert response.status_code == 200
    body = response.json()
    assert "text" not in body or body["text"] is None
    assert "summary" in body
    assert "ops lead" in body["summary"].lower() or "marcus" in body["summary"].lower()


def test_get_evidence_unknown_id_returns_json_404(client):
    response = client.get("/api/evidence/node-does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"]


def test_get_mermaid_returns_export_source(client):
    response = client.get("/api/mermaid")

    assert response.status_code == 200
    body = response.json()
    assert "flowchart TD" in body["mermaid"]


def test_root_serves_html_page(client):
    response = client.get("/")

    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    body = response.text
    assert "/static/app.js" in body

    # The trust loop depends on these endpoints -- assert the client-side
    # code actually references them rather than trusting it "looks right".
    app_js = client.get("/static/app.js").text
    assert "/api/graph" in app_js
    assert "/api/nodes/" in app_js
    assert "/api/evidence/" in app_js
    assert "/api/mermaid" in app_js


def test_raw_graph_view_is_the_default_view(client):
    # Task 0027: the graph is the source of truth, mermaid is one projection.
    # The page must ship the raw-graph renderer and offer it as the default.
    body = client.get("/").text
    assert "/static/graph.js" in body
    assert 'id="view-raw"' in body
    assert 'id="view-flow"' in body
    assert 'id="raw-container"' in body

    graph_js = client.get("/static/graph.js")
    assert graph_js.status_code == 200
    assert "/api/graph" in graph_js.text


def test_raw_graph_layout_is_deterministic(client):
    # Reloading the same graph must give the same picture, otherwise the view
    # is useless for comparing extraction runs.
    graph_js = client.get("/static/graph.js").text
    assert "Math.random" not in graph_js


def test_raw_graph_layout_settles_as_an_animation_that_stops(client):
    # Task 0032: the layout runs as a rAF tick loop, not one blocking solve,
    # and it must stop once alpha decays past its floor rather than spin
    # forever on a settled graph.
    graph_js = client.get("/static/graph.js").text
    assert "requestAnimationFrame(" in graph_js
    assert "cancelAnimationFrame(" in graph_js
    assert "ALPHA_MIN" in graph_js


def test_raw_graph_simulation_steps_on_a_fixed_timestep(client):
    # Determinism (task 0027) survives only if the step size and the alpha
    # decay are constants. Stepping on wall-clock delta time would make the
    # settled picture depend on frame timing.
    graph_js = client.get("/static/graph.js").text
    assert "Math.random" not in graph_js
    for clock in ("Date.now", "performance.now", "getTime()", "new Date"):
        assert clock not in graph_js, clock
    # The rAF callback must not consume the timestamp argument it is handed.
    assert re.search(r"function tick\(\s*\)", graph_js)


def test_raw_graph_honours_reduced_motion_in_js(client):
    # style.css has a global transition/animation kill-switch, but that is CSS
    # and cannot stop a JS rAF loop -- the media query has to be checked here.
    graph_js = client.get("/static/graph.js").text
    assert "prefers-reduced-motion" in graph_js


def test_raw_graph_drag_pins_a_node_in_the_simulation(client):
    # Defect 1: pinning used to override the *output* of the solver, so the
    # dragged node was still simulated as a free particle and its neighbours
    # settled around a phantom. A drag must set a simulation constraint.
    graph_js = client.get("/static/graph.js").text
    assert "state.pinned" not in graph_js
    assert re.search(r"\.fixed = true", graph_js)


def test_raw_graph_selecting_a_node_does_not_disturb_the_layout(client):
    # Clicking a node to select it used to reheat the simulation, so merely
    # touching one node visibly shook every other node. Only a real drag moves
    # anything, so only a real drag has anything to settle.
    graph_js = client.get("/static/graph.js").text
    assert "if (!wasClick) reheat();" in graph_js
    # And the disturbance a drag does cause must stay local rather than
    # restarting the vigorous early phase of the solve.
    reheat = re.search(r"ALPHA_REHEAT = ([\d.]+);", graph_js)
    assert reheat, "ALPHA_REHEAT not found"
    assert float(reheat.group(1)) <= 0.15


def test_raw_graph_legend_toggle_keeps_the_viewport(client):
    # Defect 2: each toggle called draw() -- a full re-solve plus a DOM
    # rebuild plus fitToContainer(), which threw away the user's pan/zoom.
    graph_js = client.get("/static/graph.js").text
    handler = re.search(
        r'box\.addEventListener\("change", \(\) => \{(.*?)\n\s*\}\);',
        graph_js,
        re.S,
    )
    assert handler, "legend checkbox handler not found"
    body = handler.group(1)
    assert "draw()" not in body
    assert "fitToContainer" not in body
    assert "reheat" in body


def test_raw_graph_view_makes_no_off_host_requests(client):
    # No CDN, no build step: everything the raw view needs is served from
    # here. The SVG namespace URI is a constant, not a fetch, and is the only
    # absolute URL allowed to appear.
    graph_js = client.get("/static/graph.js").text
    urls = set(re.findall(r"https?://[^\s\"')]+", graph_js))
    assert urls <= {"http://www.w3.org/2000/svg"}


def test_raw_graph_view_styles_process_nodes(client):
    # Without an explicit shape + colour pair a Process node renders as an
    # unstyled default rectangle, indistinguishable from a ProcessStep.
    graph_js = client.get("/static/graph.js").text
    assert 'case "Process":' in graph_js

    style_css = client.get("/static/style.css").text
    # light and dark theme both, plus a node fill rule and a legend swatch
    assert style_css.count("--rg-Process-bg:") == 2
    assert style_css.count("--rg-Process-border:") == 2
    assert ".rg-type-Process" in style_css
    assert ".rg-swatch.rg-type-Process" in style_css


def test_static_assets_are_served(client):
    for path in (
        "/static/app.js",
        "/static/graph.js",
        "/static/style.css",
        "/static/vendor/mermaid.min.js",
    ):
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.text.strip() or response.content, path


def test_mermaid_configured_without_html_labels(client):
    # Mermaid renders labels inside a foreignObject and parses them as HTML
    # by default -- downstream of any escaping, and "strict" securityLevel
    # only strips event handlers, not tags like <img>. A node name from
    # LLM-extracted content containing an <img src="..."> would make the
    # browser issue an outbound request when the diagram renders, breaking
    # the "no network calls beyond this server" constraint. htmlLabels:
    # false forces SVG <text> labels instead, closing that vector for good
    # -- assert it can't silently regress.
    app_js = client.get("/static/app.js").text
    assert "htmlLabels: false" in app_js
    assert "flowchart: { htmlLabels: false }" in app_js
