---
status: done
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Restore the graph view on the tree/DAG model

## Description

Task 0063 re-modelled the domain core and deliberately left the frontend broken.
This task makes the graph visible again on the new model. It is **not** Phase F:
the Reingold–Tilford layout, the drill-down and the tree-shaped projections stay
out. The goal is only that the app builds and draws the new graph correctly
typed and coloured.

Two things are broken and one is incidental:

1. **Nothing is in the graph store.** The Neo4j conformance suite calls
   `clear()`, so running it against the live server emptied Ariadne's graph.
   `GET /api/v1/graph` returns `{"nodes":[],"edges":[],"counts":{}}`.
2. **The frontend names types that no longer exist** — `ProcessStep`,
   `DataObject`, `Exception`, `Policy` in `legend.tsx`, `colors.ts`,
   `src/index.css` and `model.ts`; and the generated client is stale (`/mermaid`
   is gone, `GraphEdge` gained `properties`).
3. **Incidental, fix while here:** `frontend/src/components/Graph/model.ts`
   contains two literal NUL bytes in `edgeKey`'s template literal, so git has
   treated the file as binary since task 0044 — it has never produced a readable
   diff or been greppable. Write the separator as an escape.

## Acceptance Criteria

- [x] `bash scripts/generate-client.sh` is run and
      `frontend/src/client/` regenerated. It is generated — never hand-edited.
- [x] `frontend/src/components/Graph/model.ts` contains **no NUL bytes** and
      `git diff` renders it as text. (`forces.ts` had picked up a third NUL in
      task 0060's `edgeCurvatures`; fixed with it, and both are guarded by a
      byte-level test.)
- [x] `SPINE_TYPES` is `Step`, `Decision`; `SHARED_TYPES` is `DataElement`,
      `Activity`, `Role`, `System`. The spine/satellite split now mirrors the
      model's own tree/DAG split rather than approximating it.
- [x] `NODE_TYPE_ORDER` (`legend.tsx`), `NODE_TYPE_VARS` (`colors.ts`) and the
      `--graph-*` custom properties in `src/index.css` name exactly the eight
      current node types. No token for a deleted type survives, and no type is
      missing a token — a node that falls through to the `#888888` default is a
      bug, not a default.
- [x] Colors come from the theme tokens in `src/index.css`, in both light and
      dark blocks. No hardcoded palette classes (repo rule).
- [x] `cd frontend && bun run build` passes (this is `tsc` + `vite build`, so it
      is the type-check gate).
- [x] `cd frontend && bun run test:unit` passes — `forces.test.ts` keys off
      `triggers` edges, which no longer exist. Re-point it to `then`. The eight
      layout invariants it asserts are still the right invariants; do not delete
      or weaken any of them. If an invariant genuinely cannot hold on the new
      edge type, stop and report rather than loosening it.
- [ ] `frontend/tests/graph.spec.ts` passes against the running stack.
      **32 of 35 pass. The two disputed specs were rewritten after the human's
      ruling (see Ruling below); the remaining 3 failures are the `firstNode()`
      probe, deferred to task 0068 (Phase F) by that same ruling.**
- [x] The gold tree is loadable into the running store so there is something to
      see. Add a documented one-liner (or a small CLI command if one is
      warranted) and record it in `HOW_TO_TEST.md`; do not leave the reader to
      reconstruct it. (`HOW_TO_TEST.md` §2b.)

## Notes

Explicitly out of scope, deferred to Phase F: Reingold–Tilford contour packing,
the planar-tree-plus-extruded-DAG 3D arrangement, the predicate drill-down, and
the sequence-diagram projection. `forces.ts` keeps its current spine/bloom
layout for now — only the edge type it keys off changes.

The `Exception` node type is gone and is **not** replaced in the legend. A
deviation from the happy path is now a `then` edge carrying
`exceptional: true` in its properties (`docs/process-model.md` §3). Rendering
that flag is Phase F's problem, not this task's — but do not reintroduce an
`Exception` swatch to paper over it.

## Findings (2026-08-17, tdd)

Five Playwright specs still fail, all in `graph view: 3D mode`. None of them is
about types, colours or the tree/DAG split, and each was reproduced as
pre-existing where that was checkable:

1. **`firstNode()` returns `null` in 3D** — three specs (`the 3D layout settles`,
   `clicking a node in the 3D canvas`, `dragging a node in 3D`). The helper only
   accepts a node that is frontmost over a ±4px neighbourhood of its centre.
   With the 0059/0060 spine layout the nine spine nodes are spread over ~720
   world units, so at the fitted zoom every node is narrower than the 4px probe
   and the offset rays hit nothing. Measured: with `margin = 0` the helper
   immediately returns `step-open-rma`; `coverage()` reports `inside: 1`,
   `fill: 0.87`, so nothing is off-screen. Fixing it means either shrinking the
   spread or growing the nodes — a layout decision, i.e. Phase F.
2. **`switching mode keeps the current selection`** expects `highlighted > 1`
   after selecting the first list item in 2D and switching to 3D. The first item
   in process order is the `Process` root, which task 0059 deliberately keeps
   off the spine, so in 3D it has no neighbours on screen. The old gold graph
   ordered the same way (`process-returned-order` first, not a spine type), so
   this contradicts 0059's design rather than 0063's re-model.
3. **`copes with a dense graph in 3D`** asserts all 1200 mocked nodes are in the
   scene, but 3D shows the spine only, so 1066 arrive (the 134 `Process` nodes
   are excluded by design since 0059).

(2) and (3) are **disputed tests**: they encode the pre-0059 "3D shows
everything" assumption. They were not loosened. The human decides whether the
specs change or the design does.

## Ruling (2026-08-17, human) and what followed

**3D draws the tree only.** Recorded in `docs/process-model.md` §9. The two
disputed specs encoded a superseded assumption and were rewritten:

- `switching mode keeps the current selection` now selects a node that is
  actually on the spine — `[data-testid="node-list-item"][data-node-type="Step"]`
  — instead of whatever sorts first in 2D (the off-spine `Process` root). The
  three assertions are unchanged (mode is `3d`, the detail panel still shows the
  same node id, `highlighted > 1`), so the spec is no weaker; it now tests
  selection surviving a mode switch rather than which node sorts first.
  `data-node-type` was added to the list item alongside the existing
  `data-selected` / `data-related`.
- `copes with a dense graph in 3D` now asserts `state.nodes` equals the number
  of spine-typed nodes in the mock, computed from the mock array itself, plus a
  guard that the mock really does contain non-spine nodes. Exact equality, so it
  is stronger than a threshold and cannot drift with the mock's composition.

  Corrected after review: the filter first read `node.type === "Step"`, which
  was only right because the mock happened to hold no `Decision` nodes — adding
  one would have failed the spec against a correct implementation. It now
  imports `SPINE_TYPES` from `@/components/Graph/model` (Playwright resolves
  the `@/*` path mapping from `tsconfig.json`) and filters on membership, so
  the expectation tracks the model rather than a hardcoded type name. The mock
  now contains `Decision` nodes as well as `Step` and `Process`, with a second
  guard that more than one spine type is present, so the filter is doing real
  work.

**The three `firstNode()` failures are deferred to task 0068** (Phase F). The
4px probe margin was not shrunk and `forces.ts` was not touched. They are
acceptance criteria of 0068.

End state: `bunx playwright test graph.spec.ts` — 32 passed, 3 failed, the
three deferred `firstNode()` specs and nothing else.

Two 2D failures *were* fixed, because they were a real defect rather than a
stale assumption: `firstNode()` could return a node projecting underneath the
floating legend, so the spec's click hit the legend and toggled `Role` instead
of selecting anything. The helper now also requires the canvas to be the
topmost element at that point — its docstring already promised "a node that is
genuinely clickable".

Also noted, not acted on: with the gold tree's two-way forks every branch angle
is 0 or 180 degrees, so the 3D spine is planar — `depthSpread()` measures
7.5e-7. `the 3D layout is genuinely three-dimensional` passes only on floating
-point noise. That is Phase F's problem (0068 gives the third axis a meaning),
but the spec is close to vacuous until then.
