---
status: in-progress
priority: high
owner: tdd
created: 2026-08-07
updated: 2026-08-07
---

# Make the 3D graph legible: a linear spine that blooms into spheres

## Description

The 3D view read as a hairball. The project owner's brief, 2026-08-07:

> "I want the nodes and edges to look sorted and with a logic behind it. Right
> now it's a hairball. [...] the edge lengths should be normalized."

**Root cause:** `GraphScene` configured no d3 forces at all — no `d3Force`, no
`d3AlphaDecay`, and crucially **no collision force**, so nodes were free to sit
inside one another. The layout was d3-force-3d's stock defaults (charge −30, link
distance 30). Nothing needed replacing; something needed configuring that never
had been.

The design then moved three times in one session, each move driven by the owner
looking at a screenshot. The final shape is **a linear spine that blooms into
spheres**, and the discarded steps are recorded below because the *reasons* they
were discarded are the durable part.

## Where it landed

**The spine is linear.** One layer per `triggers` depth, 120 units apart, running
along one axis. A line is read as a sequence instantly; a spiral on a sphere has
to be decoded first, and at ten nodes there were never enough points for a shell
to read as a surface at all.

**Branches fan across the line.** Nodes sharing a depth sit on a small circle
perpendicular to the spine rather than queuing along it. The gold graph forks
three ways after "Record inspection decision"; placing those one after another
would say they happen in sequence, which is false.

**Only the level below is spherical.** Selecting a spine node arranges its
details on a Fibonacci lattice centred on it. That is where a sphere earns its
place: an unordered set of attachments, every direction equivalent, the third
dimension buying real room.

**Placed, not simulated.** Every node is assigned an exact point and carried
there by strength-1 `forceX/Y/Z`; charge, collision and link strength are off.
The force recipes that negotiated positions looked arbitrary however evenly they
measured, because nothing about where a node landed meant anything.
`forceX/Y/Z` rather than `fx`/`fy`/`fz`: the pin-reconciliation effect clears
`fx` for any node not in `pinnedIds` and would undo a pin set by the layout.

**The hierarchy is read from the schema, not invented.** `SPINE_TYPES` is
`ProcessStep`/`Decision`/`Exception` — exactly the types that carry `part_of`,
the complement of the existing `SHARED_TYPES`. A `Role` is not a peer of a
`ProcessStep`; it is a detail attached to several of them. The `Process` node is
excluded entirely: everything on screen is already inside it.

**Sequence became position.** The owner's sharpest observation was *"All steps
are there simultaneously"* — a process is sequential and the view said nothing
about order. The order was already in the data and never used. `triggerDepths()`
recovers it from `triggers` with a topological pass (Kahn; cycles fall through to
the neighbour-mean rule rather than deadlocking, which is what a knowledge graph
needs).

**The node list was fixed to match.** It sorted by type then *alphabetically*,
putting "Create replacement order" second and "Open RMA" fifth — so clicking down
the list jumped around a sphere that was already in sequence. Both now use
`sequenceRanks`; walking the list moves monotonically along the spine, verified
**21/21 steps** when it was still spherical.

## Measured

| | before | after |
| --- | --- | --- |
| min node surface gap | **negative** (overlapping) | positive throughout |
| nearest-neighbour CV (sphere stage) | — | **0.036** |
| layout motion stops | 5.9 s | **2.7 s** |
| canvas fill (linear + new camera) | 0.68 | **0.81** |
| satellite distance from its step | — | exactly 55 |
| branch child/parent alignment | swapped (crossing) | **1.0 and 0.5** |

`cooldownTime` trimmed 6 s → 2.5 s in 3D: the engine ticked for seconds after
the layout had stopped moving, which is the "it keeps moving" half of task 0057.

The camera fit direction changed from `(0.62, 0.42, 1)` to `(0.14, 0.34, 1)`.
The three-quarter view suited a spherical cloud and ruins a line — deep
perspective, near end huge, canvas mostly empty. Near head-on reads left to
right; the remaining lift keeps the branch fan and satellite spheres from
collapsing to a point.

## Four bugs the owner found, and why they happened

Each was a real defect that measurement had missed, so each is worth keeping:

1. **"I see absolutely no difference between the 3 options."** Correct — all
   three recipes measured an *identical* radial profile (mean shape difference
   0.000–0.001). `useSceneGraph` reuses node objects by id, deliberately, so
   filtering does not teleport the graph; each recipe therefore inherited the
   previous one's positions and settled where it began. **Deleting `x`/`y`/`z` is
   not the fix** — `three-forcegraph` reads them a frame before d3 re-seeds and
   the scene fills with `computeBoundingSphere(): radius is NaN`. Positions must
   be *written*.
2. **"The distribution of nodes in the sphere look very random?"** Correct. A
   strong radial force with charge scattering nodes across the shell is even by
   measurement and arbitrary to the eye. Replaced by assigned lattice points.
3. **A shared detail bloomed from the wrong step.** `Warehouse` belongs to two
   steps and `Support` to three; the anchor was "the first edge to any placed
   node", so a Role could appear on a step that was never clicked. Anchors are
   now decided by `spineGraph`, which knows the focus, first-writer-wins.
4. **Leaf nodes crossed.** Angles were assigned by list position, ignoring which
   branch each node continued, so an exception landed opposite its parent. Angles
   are now inherited from `triggers` predecessors by circular mean (averaging
   350° and 10° must give 0°, not 180°), and the layer is sorted by that before
   spacing.

## Decisions taken, with the ones deferred marked

- **Spine = ProcessStep + Decision + Exception.** The `part_of` types. Keeps the
  `triggers` chain unbroken; a decision point and a known failure are things that
  happen in sequence.
- **Detail level = satellites in place**, not a replaced scene: the spine stays
  put so the process never shifts out from under the reader mid-inspection.
- **Cross-step details expand one level.** A detail linking to another step's
  detail (`Warehouse escalates_to Ops Lead`) expands that step too. Bounded at
  one level deliberately — a transitive cascade would expand most of a
  well-connected process from a single click.
- **DEFERRED: the spine layer is a parameter.** The owner's framing: the legend's
  node types are *layers*, and which one orders the sphere should be a choice —
  *"tied to the information I want to highlight."* Today it is hardcoded to
  `ProcessStep` + `triggers`. `triggerDepths` already has the right shape, so
  only the spine type and the ordering edge need to become arguments. Recorded so
  that deferring it stays safe rather than becoming a corner painted into.

  | spine layer | ordered by | the view would show |
  | --- | --- | --- |
  | ProcessStep | `triggers` | the process in sequence *(current)* |
  | Role | `owned_by` | who does what; handoffs become long edges |
  | System | `requires` | which systems the work runs through |
  | DataObject | `produces` | artefacts and what makes them |

## Known limitations, stated before they are discovered

- **Long processes run off the ends.** At 120 units per layer a 40-step process
  is 4800 wide, and the fit will zoom out until labels are unreadable. Needs
  either tighter spacing at scale or a spine that wraps or curves.
- **A shared node anchored to one step leaves long edges.** `Returns Tracker`
  measured 525 units from `Open RMA`, which also uses it. Correct, but those
  accumulate: a system used by six steps gets six long edges. Options later —
  duplicate per step, or draw a stub rather than the full edge.
- **Satellite spheres of 1–3 nodes are not spheres.** Every step in the gold
  graph has 1–3 details. It will look right when a step has ten.
- **Only one total order fits a line.** Sequenced layers work; a spine chosen
  from a layer that is a *set* rather than a sequence (`Role`, `System`) would
  group rather than order, which is a different visual promise.

## Acceptance Criteria

- [x] Edge lengths normalised; nodes never overlapping.
- [x] Position encodes process sequence; list and scene share one ordering.
- [x] Details bloom from the step that was clicked, and cross-step links resolve.
- [x] Branches read as branches; no crossing leaf edges.
- [x] Settling: motion stops in 2.7 s and rendering stops (task 0050 holds).
- [x] The rejected recipes and the temporary layout picker are gone.
- [ ] **`frontend/tests/graph.spec.ts`: 29 pass, 6 fail.** It is the pre-0053
      file restored by task 0058, and it asserts a whole-graph 3D view that no
      longer exists. Every failure is in 3D and none is in 2D, which is the
      expected signature. The failing specs:

      - `3D mode › switching mode keeps the current selection`
      - `3D mode › the 3D layout settles and the animation stops`
      - `3D mode › clicking a node in the 3D canvas selects it`
      - `3D mode › dragging a node in 3D moves it in the screen-parallel plane`
      - `3D mode › copes with a dense graph in 3D`
      - `maximise and panels › selection, legend state and mode survive maximising`

      **The settling one was checked by hand and is not a regression**: measured
      live, `settled` is true, the sampled node moves 0 over 1.5 s, and it stays
      settled. The contract from task 0050 holds; the spec's *route to* the
      settled state is what changed. Most of the rest fail on selection, and the
      likely cause is that a selection now changes the visible node set (it
      blooms satellites), which the specs were written before.

      Rewriting these is the next session's first job, not an afterthought --
      and they must be re-derived from the new behaviour rather than patched
      until green, or they will encode whatever the code happens to do.
- [ ] New specs: spine membership, sequence ordering, list/scene agreement,
      anchor correctness for a *shared* detail, branch non-crossing, and sampling
      across the settling period rather than one settled frame — that blind spot
      is why tasks 0053–0055 all passed while looking wrong.
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.
- [ ] Decide whether `Process` should appear as a view title now that it is
      absent from the scene entirely.

## Notes

`d3-force-3d` is now an explicit dependency (`frontend/package.json`) with a
narrow local type declaration at `frontend/src/types/d3-force-3d.d.ts`; it ships
none. It was already installed transitively via `three-forcegraph`, but relying
on that by accident was fragile.

**Do not run `uv run pytest` against the dev stack.** The `connected_store()`
fixture calls `clear()` and wiped the live Neo4j once during this work — task
0046, filed 2026-08-05, still `backlog` and now demonstrated to destroy data in
practice rather than in theory. Nothing in this task touches Python.
