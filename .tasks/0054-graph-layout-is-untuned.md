---
status: done
priority: high
owner:
created: 2026-08-06
updated: 2026-08-06
---

# The graph layout is untuned: nodes overlap, edges tangle

## Description

Raised by the project owner 2026-08-06 looking at the maximised view: the graph
reads as messy in both 2D and 3D with a **single 25-node process**, and the
obvious worry is what that becomes at real-world scale.

The finding that makes this tractable: **there is no force configuration in the
codebase at all.** `GraphScene.tsx:763-793` passes no `d3Force`, no
`linkDistance`, no charge strength, no `dagMode`. The layout is d3-force's stock
defaults, which means:

- **No collision force.** Nothing stops two nodes occupying the same space, so
  they overlap. This is the single most visible cause of the mess.
- **Default link distance (30).** Tuned for dots, not for our `nodeRelSize={4}`
  spheres with billboarded label sprites. Edges are short relative to what they
  connect, so everything bunches.
- **Default charge (-30).** Too weak to separate a graph of this density.

So the current appearance is not the limit of force-directed layout. It is an
unconfigured one.

## What was asked, and what is actually possible

The owner proposed harmonising **edge length and angles**. Half of that is
directly actionable and half needs a different mechanism, which is worth stating
plainly so the work aims at the right thing:

- **Edge length — yes.** `linkDistance` is a real parameter. Harmonising it
  against node radius is exactly the right instinct.
- **Edge angles — not in a force layout.** Angles emerge from the physics; there
  is no parameter for them. Controlled angles come from a *layered* layout
  (dagre/ELK family), which `force-graph` exposes as `dagMode`
  (`td`/`bu`/`lr`/`rl`/`radial`).

The Neo4j Bloom reference is mostly: generous spacing, curved relationships,
captions carried inside large nodes, and a halo on selection. Worth borrowing —
but note Bloom also usually renders a *subset*, which is the real reason it
looks calm.

## Approach, in priority order

1. **Collision force + tuned link distance and charge.** Cheapest, fixes the
   overlap visible today. Scale `forceCollide` radius from the same `nodeVal`
   the renderer uses, so a high-degree node reserves the space it draws.
2. **A layered/flow mode.** A `Process` is directional — `triggers` and
   `produces` form a flow — so a left-to-right layered layout would read like a
   process diagram rather than a hairball, with far fewer crossings. This is the
   honest answer to "harmonise the angles". Offer it as a layout choice
   alongside force, the way 2D/3D is a choice (task 0050); do not replace force.
   Note `dagMode` requires an acyclic graph and the real graph will contain
   cycles — `onDagError` must be handled deliberately, not left to throw.
   Non-flow types (`Role`, `System`, `DataObject`, `Policy`) have no natural
   layer and need a stated rule.
3. **Cluster by `Process`.** A per-process centering force so each process forms
   a visual island. This is the actual answer to "many processes will be a
   mess", and it reinforces what CLAUDE.md says the graph is for — showing which
   `Role`/`System`/`DataObject` nodes are pulled between processes.

## Acceptance Criteria

- [x] A collision force is added, sized from the same value the renderer uses
      for node radius. No two nodes visibly overlap in the settled 25-node gold
      graph.
- [x] Link distance and charge are tuned deliberately, with the reasoning in the
      code — these are the numbers a future reader will most want justified.
- [x] The layout still **settles and stops** (`frameloop`, task 0050). Stronger
      forces make settling slower; if a tuning choice would leave the simulation
      running longer, that is a cost to weigh, not to ignore. `prefers-reduced-
      motion` still wins.
- [x] Layered/flow mode implemented as an additional layout choice, persisted
      like the other view state, with `onDagError` handled explicitly and a
      stated rule for node types that have no layer.
- [x] Process clustering implemented, or explicitly deferred with a reason
      recorded — it is the item that matters most for real-world graphs, so it
      should not be dropped silently.
- [ ] Judged by screenshot at 1600×1000, maximised, in 2D and 3D, on **both**
      the 25-node gold graph and the 48-node live extracted graph. Metrics that
      correlate with the complaint (node-overlap count, edge-crossing count) are
      welcome as a regression guard, but the screenshot decides.
- [x] Verified at density: the 1200-node spec from task 0050 must still settle,
      and the view must not get *slower* to the point of being unusable.
- [x] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## What landed, and what the numbers say

Measured at 1600×1000, maximised, both panels collapsed, on the 25-node gold
graph (22 visible; `Evidence` is hidden by default). "Before" is the same build
with the force configuration skipped, so it is the stock d3-force layout.

| | before | after |
| --- | --- | --- |
| 2D overlapping node pairs | 0 | 0 |
| 2D tightest surface gap (world units) | 2.39 | 46.4 |
| 2D coverage fill | 0.755 | 0.766 |
| 3D overlapping node pairs | 0 | 0 |
| 3D tightest surface gap | 21.0 | 40.5 |
| 3D coverage fill | 0.771 | 0.794 |
| 3D labels drawn | 18/22 | 21/22 |
| settle, 2D / 3D | 7.35s / 7.95s | 7.31s / 7.93s |
| settle, 1200 nodes, 2D / 3D | 9.2s / 14.9s | 9.1s / 13.1s |

**The overlap count was already zero and is not the number that moved.** 22
nodes are sparse enough that stock d3-force happened not to intersect two
spheres while leaving them 2.4 units apart — less than one node radius. The
minimum surface gap is the honest measure of the complaint, and it is what the
specs assert; a spec that only counted overlaps would have passed before this
task started.

Settling did not get slower. It is bounded by the 6s `cooldownTime` either way,
and the collision pass is grid-bucketed rather than all-pairs, so 1200 nodes
cost the same as before (marginally less in 3D). At that density the collision
constraint is not fully satisfied when the cooldown ends — 5 overlapping pairs
out of 719,400 — which is accepted: layout is not a scale strategy (task 0031
is), and 5 pairs at 1200 nodes is invisible.

**Node and label sizes had to move with the spacing.** In 2D everything is in
world units, so spreading the graph out and leaving `nodeRelSize` at 4 does not
create room — the camera just fits a bigger graph and every node draws smaller.
It got small enough that the hit-test spec could no longer find a clickable
node, which is the honest test of the ratio. `nodeRelSize` is now 10 in 2D and
6 in 3D, and the 2D label height went 6 → 12 world units (about 17 drawn pixels
at the default fit, against roughly 40 before, when several labels' worth of ink
shared the space of one).

**Flow mode** is `dagMode: "lr"`, offered alongside force and persisted in
`ariadne.graph.layout`. Only `ProcessStep`, `Decision` and `Exception` are
layered; `Role`/`System`/`DataObject`/`Policy` are shared across processes and
have no position in any one flow, `Evidence` is provenance, and `Process` is the
container rather than a station along itself. Excluded nodes still relay depth,
so two steps joined through a shared `DataObject` land on consecutive layers.
`onDagError` counts the cycles it breaks and the toolbar says so — the gold
graph itself contains **3**, which is the point: a rework loop is a finding, not
a defect, and leaving the handler off makes the view throw.

## Second round: flow mode did not read as a flow, and why

The first flow implementation was reviewed by screenshot and rejected: in 2D the
layers ran *vertically* — a tall narrow column with the right half of the canvas
empty — and in 3D nodes were clipped off the canvas edge. Two separate causes,
both found rather than guessed at.

**The column.** The layering *was* on x, exactly as `lr` implies. What was wrong
is `dagLevelDistance`, which `three-forcegraph` defaults to
`nodeCount / maxDepth * 2` — a heuristic that knows nothing about the link
distance or the node size. On the gold graph that is about 11 world units per
layer, against a link distance of 46 and nodes 20 units across, while charge
spread the *free* axis over 490. Measured extents were 299 × 490: the layered
axis was the short one. It is now set explicitly from the link distance, and
charge is much weaker in flow mode because with one axis pinned, charge can only
inflate the other. Extents are now **807 × 145**, a ratio of 5.6:1 against 0.61:1
before, and there is a spec asserting the layered axis is the long one — the
first round passed every ordering assertion while looking like a column, so
ordering alone does not capture this.

**The clipping.** `fitToGraph` only runs when `shouldFit` is set, and that was
set on a *data* change and on a mode change (which remounts the canvas), but not
on a layout change. So flow mode was framed with the camera fitted to the force
layout. Reproduced as a number before fixing: 72.7% of nodes inside the frame,
i.e. 6 of 22 off-canvas.

**Two more things the spacing change had broken**, both caught in the same
review. 2D link width is in world units, so a 0.5-unit edge that drew ~3.5px
against the old packed layout was sub-pixel against the tuned one — links are
now scaled by the same factor node size was. And the 2D fit's 0.82 factor was
reserving room for labels a second time, on top of a bounding box that already
contains them; at 0.90 the same graph fills noticeably more of the canvas.

### Final numbers, all four combinations

1600×1000, maximised, gold graph, each loaded fresh:

| | fill | inside | labels | overlaps | min gap | settle |
| --- | --- | --- | --- | --- | --- | --- |
| 2D force | 0.776 | 1.000 | 22/22 | 0 | 46.6 | 7.4s |
| 2D flow | 0.777 | 1.000 | 22/22 | 0 | 12.0 | 8.0s |
| 3D force | 0.786 | 1.000 | 21/22 | 0 | 40.7 | 9.2s |
| 3D flow | 0.660 | 1.000 | **11/22** | 0 | 36.4 | 9.2s |

1200-node: 9.1s in 2D, 14.1s in 3D — unchanged.

### 3D flow is the weak combination, and it is not a tuning problem

11 of 22 labels, against 22 in 2D flow. The flow layout is a ribbon (602 × 149 ×
170) and a perspective camera projects 22 nodes along it into a band where
20-pixel labels collide. Two measured attempts at it — a near-frontal fit
direction for flow, and a stronger flow charge in 3D to widen the cross-section
— took it from 8/22 to 11/22 and stopped improving. A layered flow is
intrinsically a 2D diagram; the third axis carries nothing here and costs
legibility. **Fixing it needs a design decision** (force 2D in flow mode? a
different label strategy for ribbons?) rather than another constant, and that is
a separate task.

**Clustering** is a per-process anchor force on a ring, inactive below two
processes (so the single-process gold graph is untouched by it). A node
`part_of` more than one process gets no anchor deliberately, so it is pulled
*between* the islands by its own links.

## Notes

**A good share of the perceived mess is labels, not positions** — see task 0053,
where 3D label size varies with camera distance and labels collide. These two
tasks will be hard to judge independently; whichever lands second gets the
credit. Consider doing 0053 first, or at least screenshotting both before
concluding either worked.

**Layout is not a scale strategy.** At 500+ nodes no arrangement is readable,
and tuning cannot fix that — the answer is showing less: process filtering and
focus+context, which is task 0031. This task should make 50–150 nodes look good,
which is worth having on its own terms. Do not let it grow into an attempt to
make 1000 nodes legible.

Do not reach for `react-force-graph` or a new layout dependency to get layered
mode. `force-graph`'s own `dagMode` is already available through
`r3f-forcegraph`, and task 0043's decision stands: the dependency generates
meshes from a layout, and we own the scene.
