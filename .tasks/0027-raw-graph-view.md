---
status: done
priority: high
owner:
created: 2026-07-28
updated: 2026-07-29
---

# Raw graph view as the default, mermaid as one projection among several

## Description

The browser UI (task 0026) presents `to_mermaid` output as *the* graph. It
isn't. `to_mermaid` is an opinionated process-flow projection: on the gold
graph it silently omits `Policy` and `Evidence` nodes and the `depends_on` and
`escalates_to` edges, and turns `Role` into a subgraph container rather than a
node. Four of eight node types and two of six edge types never appear. Someone
inspecting extraction quality — the whole point of the UI — cannot see most of
what was extracted.

Per CLAUDE.md the graph is the source of truth and every diagram is a
projection generated on demand. The UI should reflect that ordering: show the
raw property graph by default, and make each opinionated rendering an
explicitly-chosen view.

Scope of this task is the **Raw graph** view plus the view switcher. Swimlane,
BPMN and other projections are later tasks; the switcher just needs to make
room for them.

## Acceptance Criteria

- [x] A view switcher in the diagram pane, `Raw graph` (default) and
      `Process flow` (the existing mermaid render, unchanged). Selection
      persists across node selections within a session.
- [x] The raw view draws **every** node and **every** edge from `/api/graph` —
      all eight node types, all six edge types. Nothing is filtered out by
      default except `Evidence`, which starts hidden via its type toggle (it
      is provenance and would swamp the layout) and can be turned on.
- [x] Edges are labelled with their edge type and are directional.
- [x] Per-type visibility toggles for node types and edge types; counts shown
      next to each. Hiding a node type hides its incident edges.
- [x] Node shapes/colors distinguish types, reusing the existing conventions
      from `to_mermaid` and `style.css` where they exist. `Exception` nodes and
      evidence-less nodes keep the visual flags task 0026 established.
- [x] Pan, zoom, and node drag. Layout is deterministic for a given graph — no
      `Math.random()` seeding, so reloading the same graph gives the same
      picture.
- [x] Clicking a node in the raw view selects it in the existing detail panel,
      same as sidebar and mermaid clicks do today. The evidence drill-down from
      task 0026 is untouched.
- [x] Selecting a node highlights it and its incident edges in the raw view.
- [x] No new runtime dependency, no CDN, no build step. Force-directed layout
      is hand-rolled in `static/app.js` (or a sibling `static/graph.js`).
- [x] Works offline, in light and dark, at a laptop window size; the canvas
      scrolls/zooms in its own container rather than the page scrolling
      sideways.
- [x] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

No API change should be needed: `/api/graph` already returns every node and
edge with `evidence_ids` (`src/ariadne/web.py::get_graph`). Verify rather than
assume — if the raw view needs something the API does not return, add it there
rather than widening `/api/mermaid`.

`to_mermaid` (`src/ariadne/export.py`) stays exactly as it is. Its filtering is
correct *for a process flow*; the bug was calling that the graph. Do not add an
"unfiltered mermaid" exporter — mermaid's auto-layout is the thing being
replaced here, not the thing to extend.

Python-side testability is thin for a JS view. Keep the Python tests honest
(`/api/graph` returns the complete node/edge set for `.json`, `.db` and
`.sqlite` stores) rather than inventing a browser harness for this size of UI.

Related: the graph-vs-projection framing here is the same reason task 0028
keeps `index.md`/`log.md` generated rather than hand-maintained.
