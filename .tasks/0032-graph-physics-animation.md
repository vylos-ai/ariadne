---
status: backlog
priority: low
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Continuous physics simulation in the raw graph view

## Description

The raw graph view (task 0027) solves its layout in one blocking pass — 400
Fruchterman-Reingold iterations, synchronously, then draws the result — and
never moves again. Obsidian and Neo4j instead run a live simulation that settles
visibly and reacts when you drag a node, which reads as responsive rather than
static.

This started as a cosmetic request and is filed at low priority accordingly. But
the current design has two real defects that a tick loop fixes as a side effect,
which is why it is worth doing at all:

1. **Dragging is a lie.** `state.pinned` overrides the *output* of `layout()`
   (`graph.js:249-251`), it does not constrain the simulation. A dragged node is
   still simulated as a free particle for all 400 iterations from its *original*
   position, and that result is thrown away. Every other node therefore settles
   around where the dragged node would have drifted, not where you can see it.
   The drawn picture is not a solution to the layout it claims to show, and
   dragged nodes can overlap others. Neighbours also never react — a drag moves
   exactly one node.
2. **Legend toggles are destructive.** Each checkbox change calls `draw()`, a
   full 400-iteration O(n²) re-solve plus `container.innerHTML = ""`, a complete
   DOM rebuild, handler rebinding, and `fitToContainer()` — which discards the
   user's pan and zoom. Turning on `Evidence`, the most common action in the
   legend, pays all of that and loses your viewport.

Both are structural consequences of "solve once, then draw static". Neither is
worth a bespoke fix if the simulation is coming anyway.

## Acceptance Criteria

- [ ] The layout runs as a `requestAnimationFrame` tick loop with persistent
      per-node velocity, settling visibly instead of appearing pre-solved.
- [ ] **Determinism is preserved** — this is the hard constraint and the one
      most easily lost. Step the simulation on a **fixed timestep with a fixed
      alpha decay**, never on wall-clock delta time, so the settled positions
      depend only on node ids and container size, exactly as today. The existing
      `test_raw_graph_layout_is_deterministic` guard (no `Math.random` in
      `graph.js`) must still pass, and the seeded FNV-1a/mulberry32 initial
      placement stays as-is.
- [ ] The loop stops when alpha decays below a floor — it must not spin forever
      burning CPU on a settled graph.
- [ ] The loop is suspended while the raw view is hidden. `app.js` hides the
      pane with the `hidden` attribute, so a naive loop keeps ticking against an
      invisible panel.
- [ ] Dragging re-heats the simulation and neighbours respond. A dragged node is
      **pinned as a simulation constraint** — fixed position, still exerting
      repulsion and attraction on others — replacing the post-hoc output
      override. Defect 1 above is gone.
- [ ] Legend toggles no longer rebuild the DOM or reset pan/zoom; they change
      visibility and re-heat the simulation. Defect 2 above is gone.
- [ ] `prefers-reduced-motion` is honoured: settle immediately to the final
      layout with no visible animation. `style.css:91-94` already has a global
      `transition/animation: none !important` kill-switch, but that is CSS and
      will **not** stop a JS rAF loop — check the media query in JS explicitly.
- [ ] Selection highlighting, the detail panel, evidence drill-down, pan/zoom
      and the view switcher all keep working. Selection styling is class-based
      and position-independent, so it should survive untouched — verify.
- [ ] No new runtime dependency, no CDN, no build step. Still hand-rolled.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Effort is moderate and mostly confined to `graph.js` (676 lines today;
`layout()` is 91 of them). The structure is already close to what a tick loop
needs:

- `updateNodePosition(id)` (307-311) and `updateEdgePositions()` (297-305)
  already exist and already do exactly a per-frame position sync;
  `updateEdgePositions()` is called on every `pointermove` today, so per-frame
  edge redraw is already known to be affordable at this size.
- `state.nodeEls` (`Map<id, <g>>`) and `state.edgeEls` are stable within a
  `draw()`, so a tick never needs to re-query the DOM.
- Pan/zoom writes only to the root `<g>` via `applyTransform()`, independent of
  node transforms, so a tick loop will not fight it.

The main structural change: `layout()` currently keeps its particle array
(`points`, with `dx`/`dy` as per-iteration force accumulators, reset every step)
strictly local and copies only `{x, y}` out. The simulation state has to become
persistent on `state`, and `dx`/`dy` have to become real velocities carried
between ticks. Separating "re-solve" from "rebuild DOM" — currently the same
operation inside `draw()` — is the other half of the work.

Note the cooling schedule is derived from the iteration count
(`cooling = temperature / (ITERATIONS + 1)`), so it cannot simply be reused; an
alpha-decay schedule replaces it.

`fitToContainer()` (337-360) recomputes the viewport transform from position
extents. Do **not** call it per tick — the viewport would drift continuously
while the graph settles. Fit once on first draw, as now.

Out of scope: performance work for large graphs. The repulsion pass is O(n²) and
stays O(n²) here — a tick loop removes the *freeze* (work is spread across
frames) but not the total cost. Barnes-Hut or spatial partitioning is a separate
task, and task 0031's process filter is the more important mitigation because it
keeps the drawn subset small in the first place.
