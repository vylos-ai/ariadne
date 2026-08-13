---
status: done
priority: high
owner:
created: 2026-08-06
updated: 2026-08-07
---

# Flow mode is rejected — find a better way to structure the graph visually

## Description

**The project owner's verdict, 2026-08-06: "The Flow feature is useless, though
and I don't like it — we will need to re-do this or find a better way to
structure the graph visually."** That applies to flow mode as a whole, not only
the 3D half this task was originally filed to fix.

Taken at face value and not argued with. Flow mode was the orchestrator's
suggestion during task 0054's design, offered as the honest answer to "harmonise
the edge angles". It was built, it works as specified, and it does not earn its
place. The specification was the wrong one.

**Why it disappoints, which matters for whatever replaces it.** `dagMode` assigns
each node a layer by graph depth and pins one axis. That is all it does. It does
**not** minimise edge crossings, order nodes sensibly within a layer, or route
edges — the things that actually make a Sugiyama-style layered diagram readable.
So the result is a graph that is technically layered and visually barely better
organised than force, with the freedom that made force look natural taken away.
In 3D it is worse still (11/22 labels against 22/22 in 2D flow) because a
layered flow is intrinsically a 2D diagram and the third axis carries nothing.

Measured state as built, 1600×1000, maximised, gold graph:

| | fill | inside | labels | min gap |
| --- | --- | --- | --- | --- |
| 2D force | 0.776 | 1.000 | 22/22 | 46.6 |
| 2D flow | 0.777 | 1.000 | 22/22 | 12.0 |
| 3D force | 0.786 | 1.000 | 21/22 | 40.7 |
| 3D flow | 0.660 | 1.000 | 11/22 | 36.4 |

## First decision: remove it or keep it while a replacement is found

Removing it is a real option and probably the right default. It is a toolbar
control, a persisted setting, a cycles badge, `dagMode`/`dagNodeFilter`/
`onDagError` wiring, a `layerX` cache and a set of specs — all carrying weight
for a feature the owner does not want. Force layout, tuned, is a good view on its
own.

Keeping it costs maintenance on every future change to `GraphScene.tsx`. Decide
explicitly; do not leave it in place by default because deleting feels wasteful.

## Directions worth exploring for the replacement

Not a menu to implement — options to weigh, prototype cheaply, and screenshot
before committing to one.

1. **Swimlanes by `Role`.** The strongest candidate, because it is what the
   domain already means. CLAUDE.md lists *swimlane* as a first-class projection
   target, and `owned_by` gives the lane assignment for free. Horizontal bands
   per Role, process order left to right: this is how every business reader
   already expects a process to look, and it makes "who does what, and where it
   is handed over" visible — handoffs become lane crossings, which is exactly
   where real process problems live.
2. **A real layered layout** (dagre/ELK) with crossing minimisation and
   within-layer ordering — what `dagMode` only gestures at. Costs a dependency
   and would need weighing against task 0043's decision that we own the scene;
   a layout library that only computes positions is a different thing from a
   renderer, so it is arguable.
3. **Clustering as the primary structure.** 0054 already built a per-process
   cluster force that is inactive below two processes and never got a fair test
   on the single-process gold graph. On a multi-process graph it may deliver
   most of the structural clarity flow was meant to provide, with none of the
   rigidity.
4. **Focus + context instead of global layout.** Pick a node, lay out its
   neighbourhood properly, fade the rest. At real scale this beats any global
   arrangement, and it converges with task 0031's process filter.

## Acceptance Criteria

- [ ] Decide and record whether flow mode is removed now or kept until a
      replacement lands. If removed, remove it fully — toolbar control, persisted
      key, badge, dag wiring, specs — with no half-state left behind.
- [ ] Prototype at least two of the directions above far enough to screenshot at
      1600×1000 on both the 25-node gold graph and the 48-node live extracted
      graph. Judge on the screenshots, not on the description.
- [ ] Whatever is chosen must be better than tuned force on a graph the owner
      actually looks at. If nothing beats plain force, that is a legitimate
      result — say so and keep force alone rather than shipping a second
      mediocre layout.
- [ ] Non-negotiables unchanged: the layout settles and rendering stops (task
      0050), `prefers-reduced-motion` wins, theme tokens only, generated client
      untouched.
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## Notes

**Sequence after task 0057.** 0057 may reduce the force layout's charge to fix
the settling transient, which changes how every layout looks. Prototyping
against numbers that are about to move wastes the effort.

The lesson worth carrying: flow was specified from a plausible-sounding argument
about a layout algorithm, and nobody looked at a picture of the result until it
was built. Prototype and screenshot *first* next time — for anything whose whole
value is visual, that ordering is cheap and would have saved this.

## Resolution, 2026-08-07 (task 0058)

**First decision answered: removed now, in full.** `git revert 4544a94` --
toolbar control, persisted `layout` key, cycles badge, dag wiring, `layerX`
cache, `fitDirection`'s flow pose and every flow spec. No half-state left
behind. The task files stay; the reasoning in them is worth more than the code
was.

The revert went wider than flow on the owner's explicit choice: `forces.ts` and
the whole layout tuning went with it, since they shipped in the same commit and
task 0057 suspected them. The layout is d3-force's stock configuration again.

**The replacement question stays open and moves to the owner**, who has said he
has context to give on how the graph view should be structured. The four
directions above (swimlanes by `Role`, a real layered layout, clustering,
focus+context) are untouched input to that conversation, not decisions -- and
none of them were prototyped, so the acceptance criterion asking for two
screenshotted prototypes is unmet and deliberately left for whatever replaces
this.

The lesson in the Notes is the one to carry forward: screenshot first.
