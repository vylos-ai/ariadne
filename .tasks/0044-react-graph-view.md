---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# React graph view on r3f-forcegraph (2D first)

## Description

Task 0042 deleted the hand-rolled `static/graph.js` UI. Task 0043 decided its
replacement: **`r3f-forcegraph` on React Three Fiber**, 2D first with a 3D mode
as a follow-up. Read 0043's Decision section before starting — it records *why*
this layer of the stack, and the reasoning constrains how this is built.

This task builds the graph view. It is the first thing the project owner will
actually judge the system by, so "a human can check a fact against its evidence
quickly" is the bar, not "the demo looks impressive".

### The one architectural rule

**We own the three.js scene.** `r3f-forcegraph` was chosen over the all-in-one
`react-force-graph` precisely so the dependency's only job is generating meshes
from a force layout — we own the canvas, camera, lighting, materials and
interaction. Do not reach for `react-force-graph` because it is faster to a
result; that reintroduces exactly the lock-in the choice was made to avoid.

### Data flow

Render from the existing REST API, never from Neo4j directly — CLAUDE.md's core
bet is that the graph is the source of truth and every visualization is a
projection. Use the **generated** client at `frontend/src/client/` (`readGraph`
and friends, backed by `/api/v1/graph`, `/api/v1/nodes/{id}`,
`/api/v1/evidence/{id}`). Never hand-write API types — regenerate with
`bash scripts/generate-client.sh` if a signature changes.

## Behaviour to (re-)establish

Task 0042 deleted 13 frontend tests along with `graph.js`. Per 0043 they are a
**specification, not a mandate to reimplement the old code**. Each below either
carries over or is explicitly dropped:

| Behaviour | Carries over? |
|---|---|
| Node selection highlights neighbours, de-emphasises unrelated edges | **Yes** — core to reading the graph |
| Clicking a node surfaces its evidence/provenance | **Yes** — the trust boundary, the whole point |
| Process filtering + process landscape (task 0031) | **Yes** |
| Pan/zoom survives UI toggles (e.g. legend) | **Yes** |
| Drag pins a node as a layout *constraint*, not an output override | **Yes** — the old test caught a real defect here |
| Honours `prefers-reduced-motion` | **Yes** — accessibility, and physics animation is the trigger |
| Nodes styled distinctly by `NodeType`; `Process` nodes distinct | **Yes** |
| No off-host network requests | **Yes** — was a real finding; keep assets local |
| Layout settles and the animation *stops* | **Yes** — a permanently spinning simulation burns GPU |
| Deterministic SVG layout / fixed-timestep simulation | **Dropped** — meaningless on a GPU renderer. Assert *settling* and *stability*, not pixel-identical coordinates |
| Static asset serving, mermaid `htmlLabels: false` config | **Dropped** — those tested the deleted Starlette app. Mermaid, if kept, is a separate concern from this view |

## Acceptance Criteria

- [x] `three`, `@react-three/fiber` and `r3f-forcegraph` added to
      `frontend/package.json`. Check for a `@react-three/drei` need before adding
      it — do not pull it in speculatively. *(drei not needed: the camera
      controls are ~60 lines of our own wheel/pointer handling, and labels are
      canvas-texture sprites. `@types/three` added as a dev dependency — `three`
      ships no types of its own.)*
- [x] A graph route under `frontend/src/routes/_layout/` (authenticated, like the
      other `_layout` routes), reachable from `frontend/src/components/Sidebar/`.
      *(`routes/_layout/graph.tsx`, linked from `AppSidebar.tsx`.)*
- [x] The view renders the real graph from `readGraph()` via the generated
      client. No hand-written API types, no direct Neo4j access from the browser.
      *(`GraphService.readGraph/readNode/readEvidence`; `frontend/src/client/`
      untouched.)*
- [x] **2D layout** — `numDimensions: 2` with an orthographic (or locked
      perspective) camera. Build it so switching to 3D later is a layout+camera
      change, not a rewrite. *(Both live in `GraphScene.tsx`; 3D is that prop
      plus orbit controls.)*
- [x] Every "Yes" row in the behaviour table above is implemented.
- [x] **Colors come from the theme tokens in `frontend/src/index.css`**, never
      hardcoded palette classes or hex literals. Node-type colors must work in
      both light and dark themes. (Hardcoded colors are a review WARNING in this
      repo.) *(Nine `--graph-*` tokens per `NodeType` plus edge/dim/highlight, in
      `:root` and `.dark`; `colors.ts` resolves them from the live computed
      style through a 1x1 canvas, because three.js cannot parse `oklch()`.)*
- [x] Empty and error states handled: an empty graph, an unreachable API, and a
      graph large enough to matter must all behave sensibly rather than render a
      blank canvas. *(All three have specs; 2,000 nodes settles and stops.)*
- [x] Playwright specs in `frontend/tests/` covering at least: the view loads and
      renders nodes; selecting a node highlights neighbours; selecting a node
      shows its evidence; the process filter narrows the view; reduced-motion is
      honoured. Note `frontend/tests/auth.setup.ts` — these routes need a
      logged-in session. *(14 specs in `frontend/tests/graph.spec.ts`.)*
- [x] `bun run lint` (biome) and `bun run build` (tsc + vite) both pass. There is
      no unit-test layer in this frontend; Playwright is the test surface.
- [x] `uv run pytest` still passes — the backend must need no changes. If it does,
      say why; the API was built for exactly this consumer. *(No backend change.
      See the note on pre-existing Neo4j test flakiness below.)*

## Notes

**TDD shape.** The test surface is Playwright, which needs the stack running
(backend + Postgres + Neo4j + a seeded graph). Write the failing spec first where
that is practical. Where standing the stack up first is unavoidable, say so in
the report rather than quietly skipping the red step.

**Performance is the reason this stack was chosen** — don't render 25 nodes in a
way that falls over at 2,500. Prefer instanced/pooled meshes over per-node React
components.

**Out of scope:** the 3D mode (follow-up task), mutation/editing of the graph
(read-only until the Phase 5 supersede model is designed), BPMN export, and any
change to the graph API.

**Testing a WebGL view.** There is no DOM to assert a canvas against, so the
view publishes the state that *drives* the renderer as a `data-graph-state`
JSON attribute on the canvas wrapper (node/edge counts, settled, reduced
motion, highlighted-node and dimmed-edge counts, pinned ids, zoom), and
`window.__ariadneGraph` exposes read-only node positions and their screen
projection so a spec can drive a real drag rather than fake one. Both are
deliberate, documented seams, not incidental leakage.

**Pre-existing flakiness found, not introduced (report only).** `uv run pytest`
passes cleanly (329) but fails intermittently — roughly 1 run in 3 when run
repeatedly — and *only* in the `[neo4j]`-parameterized tests, with
cross-contamination shapes (`assert 76 == 38`, "node does not exist",
`Neo.ClientError.Statement.EntityNotFound`). Every test shares one live server
and clears it in its own fixture; `backend/tests/api/routes/test_graph.py:54`
also leaks an unclosed `open_store(uri_from_env())` per Neo4j test. No Python
was changed by this task. Worth its own task.

**A live Neo4j is available** at `bolt://localhost:7687` (container
`ariadne-neo4j-dev`, user `neo4j`, password `localdevpassword` — throwaway local
dev credentials, never commit them). It currently holds the Phase 0 gold graph:
25 nodes, 38 edges across 9 node types and 7 edge types. Good real data to build
against; `backend/tests/fixtures/returned_order/gold_graph.json` is the same
graph as a file.
