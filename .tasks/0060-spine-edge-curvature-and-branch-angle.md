---
status: done
priority: high
owner:
created: 2026-08-13
updated: 2026-08-13
---

# Straighten the spine edges, and stop the branch fan overwriting inherited angles

## Description

Two defects the project owner found in the task 0059 layout, both visible in
screenshots taken 2026-08-13. Neither is a regression from a previous view —
both are new surface exposed by making the layout linear, which is exactly the
kind of thing a straight line makes obvious and a hairball hid.

### 1. Every edge is bowed, and nothing needs separating

The owner's report:

> "The edges between the now straight nodes have a curve. That only makes sense
> if there are more edges, I guess, but right now it looks a bit odd."

That reading is correct, and the code agrees with it. `GraphScene.tsx:890` sets

```tsx
// A slight curve in 3D separates edges that would otherwise overlap
linkCurvature={is3d ? 0.12 : 0}
```

The rationale is sound but the application is unconditional. Curvature earns its
place only where two edges would otherwise be drawn on top of one another — i.e.
where a node *pair* carries more than one edge. **In the gold graph no pair
does**; checked directly:

```cypher
MATCH (a)-[r]->(b) WITH a,b,collect(type(r)) AS types
WHERE size(types) > 1 RETURN a.label, b.label, types
-- (no rows)
```

So the curve currently separates nothing at all, and spends its whole effect
bowing a spine whose entire job is to read as a straight sequence. On the
`Inspection outcome → Record inspection decision` edge — two nodes at the same
radius, on the axis — the bow is pure noise.

**Fix:** make `linkCurvature` a per-link accessor rather than a constant. Zero
for a link that is the only one between its unordered node pair; a fan for the
ones that are not, spread by index so *n* parallel edges stay distinguishable.
The original intent is kept and applied where it is true.

### 2. A branch's continuation is rotated off its parent's side

The owner's report, on the second screenshot:

> "The Denial notification sometimes skipped Exception still it not aligned with
> the graph direction."

Also correct. Task 0059 fixed leaf crossing by *inheriting* each node's angle
from its `triggers` predecessors, and the comment in `forces.ts` says so. The
last three lines of that block then throw the inherited value away and keep only
the ordering:

```ts
const start = preferred.get(members[0]) ?? 0
members.forEach((id, index) => {
  angleOf.set(id, start + (2 * Math.PI * index) / members.length)
})
```

The inherited angle survives only when the layer's size happens to produce the
same spacing as its parents' layer. Measured on the live graph, spine only:

| node | depth | parent | parent angle | inherited | **assigned** |
| --- | --- | --- | --- | --- | --- |
| Create replacement order | 5 | Record inspection decision | 0° | 0° | 0° |
| Process refund | 5 | Record inspection decision | 0° | 0° | −120° |
| Notify customer of denial | 5 | Record inspection decision | 0° | 0° | 120° |
| Manual reship handoff bottleneck | 6 | Create replacement order | 0° | 0° | 0° ✓ |
| **Denial notification sometimes skipped** | 6 | Notify customer of denial | **120°** | **120°** | **180°** ✗ |

Layer 6 holds two nodes whose parents sit 120° apart. Sorting by preference puts
`Manual reship` first, so `start = 0`, and the even spacing then places the
second member at `0 + π` — dragging `Denial notification` 60° around the spine,
away from the branch it continues. Its edge leaves the axis at **33°** where its
sibling's leaves at **7°**.

Layer 5's three-way fan is *right by luck*: all three share one parent at 0°, so
even spacing is the only thing separating them, and it must keep doing that.

**Fix:** inherited angles are kept, not overwritten. Even spacing becomes the
tie-breaker it was meant to be:

- Members whose preferred angles are (near) equal — siblings off one parent —
  spread within a bounded arc centred on that shared angle, so a fork still fans.
- Members with distinct inherited angles keep them.
- Members with no predecessor at all fill the widest remaining gaps.

The layer-5 fan must be unchanged by this; it is the regression guard.

## Acceptance Criteria

- [x] `linkCurvature` is per-link: 0 for a lone edge between a pair, fanned for
      parallel ones. The spine reads straight in 3D.
- [x] A node with a single `triggers` predecessor is placed at its predecessor's
      angle. `Denial notification sometimes skipped` sits at 120°, not 180°, and
      its edge leaves the axis at the same angle its sibling's does.
- [x] Siblings sharing one parent still fan apart — the three-way fork after
      `Record inspection decision` keeps its 120° spacing.
- [x] No leaf edges cross (the task 0059 property that inheritance bought).
- [x] `bun run lint` and `bun run build` pass.
- [x] Covered by unit tests under `bun test`, not Playwright (owner's call,
      2026-08-13). `forces.ts` was kept free of React and three precisely so its
      recipes are testable without a canvas, and both defects here are plain
      math over node objects. `bun test` is built into the runtime, so this adds
      a test command, not a dependency.

## Notes

Found while bringing the stack up for review of the 0059 commit (`6985ade`).

**Implementation note, `bun:test` and `tsc`.** `bun test` needs no dependency,
but `import { expect, test } from "bun:test"` has no type declarations without
`@types/bun`, so `tsc -p tsconfig.build.json` failed on the new spec. Rather
than add the dependency the criterion above avoids, `src/**/*.test.ts` is
excluded from both `tsconfig.json` and `tsconfig.build.json` — the same
treatment `tests/**/*.ts` (Playwright) already gets. The specs are still linted
by Biome and still type-stripped and run by bun; they are simply not part of the
production type-check. `bun test` is scoped to `src/` by the `test:unit` script
so it never picks up the Playwright specs, which fail under it.

**Reviewed 2026-08-13, `VERDICT: APPROVE`, no findings.** This was the first task
run under the rewritten `reviewer` spec, which imagines wrong implementations
*before* reading the tests. Four of its five falsifications were caught by
existing tests. The fifth is an honest gap worth recording rather than hiding:

> **multiple orphans in one layer** — a second member with no `triggers`
> predecessor should land in the *next* widest gap, not the same one. The
> `widestGap()` implementation accumulates assigned angles and does handle this,
> but no test covers it, because the gold graph's spine has only one orphan.

Not fixed: fabricating a synthetic fixture to cover a case the real data cannot
produce would pin an implementation detail rather than a requirement. Worth a
test the first time a real graph has two roots in one layer.

**Unrelated, found in passing:** `frontend/src/components/Graph/model.ts`
contains two literal NUL bytes, in `edgeKey`'s template literal:

```ts
return `${edge.type}\0${edge.source}\0${edge.target}`   // written as raw NULs
```

Git therefore treats the file as **binary** — it has shown as `Bin 6179 ->
10980 bytes` in every diffstat since task 0044, so the file has never produced a
readable diff or been searchable with plain `grep`. The separator choice is
fine; writing it as an escape rather than a raw byte would restore both. Not
fixed here because it is not part of either defect above — worth its own small
task.
