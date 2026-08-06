---
status: todo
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

- [ ] A collision force is added, sized from the same value the renderer uses
      for node radius. No two nodes visibly overlap in the settled 25-node gold
      graph.
- [ ] Link distance and charge are tuned deliberately, with the reasoning in the
      code — these are the numbers a future reader will most want justified.
- [ ] The layout still **settles and stops** (`frameloop`, task 0050). Stronger
      forces make settling slower; if a tuning choice would leave the simulation
      running longer, that is a cost to weigh, not to ignore. `prefers-reduced-
      motion` still wins.
- [ ] Layered/flow mode implemented as an additional layout choice, persisted
      like the other view state, with `onDagError` handled explicitly and a
      stated rule for node types that have no layer.
- [ ] Process clustering implemented, or explicitly deferred with a reason
      recorded — it is the item that matters most for real-world graphs, so it
      should not be dropped silently.
- [ ] Judged by screenshot at 1600×1000, maximised, in 2D and 3D, on **both**
      the 25-node gold graph and the 48-node live extracted graph. Metrics that
      correlate with the complaint (node-overlap count, edge-crossing count) are
      welcome as a regression guard, but the screenshot decides.
- [ ] Verified at density: the 1200-node spec from task 0050 must still settle,
      and the view must not get *slower* to the point of being unusable.
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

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
