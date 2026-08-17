---
status: done
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase F: Reingold–Tilford tree layout with data sub-graphs

## Description

Draw the model the way the model is shaped. This is the visualisation the
re-model was for, and the first arrangement where 3D means something.

**The tree is planar.** Reingold–Tilford lays a tree out in a plane with two
guarantees the current heuristic only approximates: children stay under their
parent, and siblings never overlap — achieved by contour-based packing, which
tracks the left and right silhouettes of each subtree and slides them together to
the minimum non-overlapping distance. `forces.ts` currently fans siblings on a
fixed-radius circle (`BRANCH_RADIUS`, scaled by `sqrt(size/2)`) and hopes.

**The data DAG extrudes off that plane.** The third axis is depth *into the data*:
tree on the surface, the `DataElement`/`Activity`/`Role`/`System` sub-graph
hanging off it. This is the first principled meaning the 3D view has had — the
previous spine spent the along-axis on sequence and *both* cross-axes on
branching, leaving nothing for 3D to say.

**The drill-down shows dependencies, not neighbours.** Opening a `Decision`
reveals the elements its predicate references and their `derived_from` /
`sourced_from` chains — not "related data" but *the data this decision cannot be
made without*. That set is exactly what Phase C (task 0065) computes, so the view
and the readiness report cannot disagree.

`triggerDepths`'s Kahn topological sort (`forces.ts:200`) is replaced by plain
tree depth. A tree needs no topological sort; that function existed because the
old `triggers` edges formed a DAG.

## Acceptance Criteria

### Layout

- [x] Reingold–Tilford with contour-based packing, in `forces.ts`, kept free of
      React and three so it stays unit-testable without a canvas (the standing
      example in CLAUDE.md's test strategy).
- [x] Siblings never overlap, and the tree is no wider than it needs to be —
      assert both, on a subtree deep enough that a naive fixed-radius fan would
      collide.
- [x] A parent is centred over its children.
- [x] No `then` edge crosses another. The existing crossing test is the guard.
- [x] The tree occupies a plane; the data DAG is placed off it. A node from each
      layer must be distinguishable by its third coordinate alone.
- [x] `forces.test.ts`'s existing invariants survive. Where the new algorithm
      makes one obsolete rather than false, say which and why in the notes —
      do not delete it silently.

### Drill-down

- [x] Selecting a `Decision` surfaces the transitive `derived_from` /
      `sourced_from` closure of the elements its predicate reads.
- [x] The set shown is identical to what `readiness.py` reports for that
      decision. Assert this against `gold_tree.json` rather than trusting two
      implementations to agree.
- [x] Elements are distinguishable by class — `system-backed`, `human-only`,
      `unsourced` — through theme tokens in `src/index.css`, not hardcoded
      palette classes.

### Projections

- [x] A tree-shaped mermaid renderer returns, replacing what task 0063 deleted:
      `then` edges as the flow, branch `outcome` as edge labels, `exceptional`
      branches visually distinct. Restore the CLI command and the API route.
- [x] A sequence-diagram projection for a `Step`'s I/O, with `Role` and `System`
      as lifelines and `reads`/`writes` as messages.

### Inherited from task 0064 — three red Playwright specs

Deferred here deliberately, because 0068 replaces the layout they fail against.

- [x] `the 3D layout settles`, `clicking a node in the 3D canvas` and `dragging a
      node in 3D` currently fail: `firstNode()` requires a node to be frontmost
      over a ±4px probe, and the 0059 spine spreads nine nodes over ~720 world
      units, so at the fitted zoom every node is narrower than the probe. Fix by
      the layout and camera fit, **not** by shrinking the margin — the margin is
      what guarantees the node is genuinely clickable rather than occluded.
- [x] `the 3D layout is genuinely three-dimensional` currently passes on
      floating-point noise (`depthSpread()` measures 7.5e-7) because every fork in
      the gold tree is two-way, making the spine planar. Once the third axis
      carries the data DAG this must assert a real separation. A spec that reports
      safety it does not provide is worse than no spec.

### Gates

- [x] `cd frontend && bun run test:unit && bun run lint && bun run build`
- [x] `cd frontend && bun run test` (Playwright, stack up)
- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .`
- [x] `bash scripts/generate-client.sh` after any route change.

## Notes

### What the new algorithm did to the eight existing invariants (2026-08-17)

Nothing was deleted silently and nothing was loosened. Four of the eight
measured the *old* geometry -- a fixed-radius fan across the axis, where a
node's place in a branch was an **angle** -- and Reingold-Tilford has no
angles: the tree is planar, so a position is a depth and a cross-axis offset.
Those four are restated in the new geometry, keeping the property and changing
the measurement. Two survive verbatim. Two are obsolete for a reason.

| Old invariant | Now | Why |
| --- | --- | --- |
| `a branch continues at its predecessor's angle` | restated as `a lone child sits under its parent; a fork splits either side of it` | Same property (a continuation must not be rotated off the branch it continues, task 0060's complaint); measured as an equal cross-axis offset instead of an equal angle. |
| `siblings off one predecessor still fan apart` | **obsolete**, replaced by `siblings never overlap, and the tree is no wider than it needs to be` | It asserted a fan of exactly `360/n` degrees on a circle. That is the heuristic being removed, not a property of the drawing: RT separates siblings by *contour*, so what "apart" means now is a minimum world-space gap plus no wasted width. The old assertion is not merely differently-measured, it is false of any correct RT layout. |
| `every fork member sits off the axis, its parent on it` | **obsolete**, replaced by `a parent is centred over its children` | The old rule put the parent on the axis and everything else off it, which only holds when branches fan around a single centre line. RT centres a parent over its children *wherever they are*, so "the parent is at radius zero" is false as soon as one subtree is wider than its sibling. The underlying claim -- a fork's members are separated and the parent sits between them -- is the replacement. |
| `no then edges cross between two layers` | kept, remeasured | The task names this as the guard and it stays. The crossing condition is unchanged (an order inversion between two layers); it now compares cross-axis offsets instead of angles. Falsified against a layout that mirrors odd depths. |
| `a layer with no inherited angle falls back to even spacing` | restated as `two roots are packed side by side without overlapping` | The case is a forest, which is still real; the answer is no longer "space the layer evenly from zero" but "pack the second tree against the first's contour". |
| `a member with no predecessor fills the widest remaining gap` | **obsolete**, not replaced in the tree | It existed because non-tree nodes were forced into a spine layer and had to be given an angle they could not inherit. Under this layout a non-tree node is never on the tree at all -- it is a DAG node and lives off the plane -- so the case cannot arise. Its replacement in spirit is `the data DAG hangs off the tree's plane, one ring per derivation hop`. |
| `a lone edge between a pair is not curved` | kept verbatim | Curvature is unrelated to the tree layout. |
| `parallel edges between one pair fan apart` | kept verbatim | Same. |

### Two things found on the way, worth stating

- **`nodeRelSize` was being read as a volume.** `GraphScene.nodeRadius`
  computed `cbrt(val * relSize / ((4/3) * PI))`; `three-forcegraph` actually
  draws `SphereGeometry(cbrt(val) * relSize)`. Harmless while `relSize` was 4
  and only `layout().minSurfaceGap` read the number -- and a factor of ~500 the
  moment the constant was made to mean world units, which showed up as the 3D
  camera fitting a bounding box 7,800 units wide (coverage `fill` 0.041). Both
  the formula and the comment stating it are corrected; `fill` is now 0.87.
- **The precedence of `System` over `Role`** in the readiness classification is
  not pinned by the gold tree, on either side: no element there terminates at
  both. The frontend test now pins it with a synthetic two-terminus element;
  `backend/tests/ariadne/test_readiness.py` still does not, and that gap is
  left as found rather than widened here.

Depends on 0063 (schema), 0064 (the view rebuilt on the new types) and 0065
(readiness — the drill-down must agree with it).

Open in the model and **not** to be resolved here: n-way branch representation
(`docs/process-model.md` §8). RT handles n children fine; the question is how a
`Decision` expresses three outcomes, and that is a schema question.

The tree is guaranteed to be a strict tree — `validate()` enforces one parent and
no cycles (task 0063). RT may rely on that invariant rather than defending
against violating it, but should fail loudly rather than silently mis-draw if
handed a graph that breaks it.
