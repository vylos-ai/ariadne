---
status: done
priority: high
owner:
created: 2026-08-07
updated: 2026-08-07
---

# Revert the graph view to its post-0052 state

## Description

**The project owner's instruction, 2026-08-07:**

> Perhaps it would be even best to revert the changes that lead to this "flow"
> view and I am also not happy about the flickering labels. [...] I would like
> to return to the state before these changes, since the 3d view was good
> before. The full screen view works very well, though.

Taken at face value: go back, do not patch forward.

## What was done

`frontend/src/components/Graph/*` and `frontend/tests/graph.spec.ts` are now
**byte-identical to commit `44ed864`** — the state after task 0052 (maximise +
collapsible panels), before task 0053 (labels) and task 0054 (flow + layout
tuning). Verified with `git diff 44ed864 -- frontend/`, which is empty.

So this undoes, in full:

- **Flow mode** (0054) — toolbar control, persisted `layout` key, cycles badge,
  dag wiring, the `layerX` cache, the flow camera pose, the flow specs.
- **The force tuning** (0054) — `forces.ts` deleted; charge is back to
  d3-force's stock −30 from −1400/−900, link distance 30 from 46.
- **The label pass** (0053) — declutter, screen-space constant sizing, the
  halo, the `labels()` introspection. World-space sprites, every label drawn.

Task files are kept; the reasoning in them is worth more than the code was.
Task 0052 is untouched — explicitly praised.

## How the scope was reached, including the wrong turn

Two corrections, both from the owner, both worth recording because the same
mistake is easy to repeat:

1. **The first cut was too narrow.** It removed the declutter pass and kept
   0053's constant sizing and halo, on a reading of "flickering labels" as the
   declutter churn from task 0055. The owner had in fact written *"they
   disappear, when they overlap with the node"* — which is depth testing
   clipping a label behind a nearer sphere, a different mechanism entirely.
2. **The fix for that was a patch, not a revert.** Disabling `depthTest` on the
   3D sprites would have worked, but the instruction was to go back to a state
   that worked, and stacking a third fix on two reverted ones is not that. The
   owner said so directly: *"I also asked you to revert the changes to the
   point where it did work. Now I think you add fixes on top?"* Reverted, and
   the patch discarded.

The lesson: when the instruction is "go back", `git checkout <commit> -- <path>`
is the whole job. Reading the report as a bug to diagnose is the error.

## Verification

- `git diff 44ed864 -- frontend/` is empty.
- 35/35 `graph.spec.ts` pass against the live stack.
- `bun run lint`, `bun run build` clean.
- Confirmed by the owner in his own browser after a hard reload — the first
  check looked wrong to him only because Firefox had cached the old bundle.

## Notes

**The Neo4j graph was destroyed during this task and restored by hand.**
`uv run pytest` was run against the dev instance, and the `connected_store()`
fixture calls `clear()` — task 0046 exactly, filed 2026-08-05, still `backlog`.
Restored from `backend/tests/fixtures/returned_order/gold_graph.json` (25 nodes,
38 edges, matching what was on screen before). 0046's guard is still folklore
rather than code, and this is the second time it has cost real time.

Tasks 0053, 0055, 0056 and 0057 are closed by this; see each for its
disposition. Next is the owner's own follow-up on how the graph view should be
structured.
