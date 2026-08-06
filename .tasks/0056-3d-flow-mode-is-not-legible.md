---
status: todo
priority: medium
owner:
created: 2026-08-06
updated: 2026-08-06
---

# 3D flow mode is not legible

## Description

Split out of task 0054 on 2026-08-06 rather than half-fixed, at the implementing
agent's recommendation and with the orchestrator's agreement.

0054 delivered force tuning (2D and 3D) and flow mode in 2D, all verified good by
screenshot. **3D flow is the one combination that does not work.** Measured at
1600×1000, maximised, gold graph:

| | fill | inside | labels | min gap |
| --- | --- | --- | --- | --- |
| 2D force | 0.776 | 1.000 | 22/22 | 46.6 |
| 2D flow | 0.777 | 1.000 | 22/22 | 12.0 |
| 3D force | 0.786 | 1.000 | 21/22 | 40.7 |
| **3D flow** | 0.660 | 1.000 | **11/22** | 36.4 |

Half the labels are suppressed by 0053's declutter pass, against 22/22 in 2D
flow. Nothing is off-canvas and nothing overlaps — the layout is *correct*, it
is simply unreadable.

**Why, and why it is not another constant.** A layered flow is intrinsically a
2D diagram. `dagMode="lr"` pins one axis, so the graph becomes a ribbon —
measured 602 × 149 × 170. A perspective camera projects 22 nodes along that
ribbon into a narrow band, and fixed-size 20px labels (task 0053) collide there
no matter how the camera is placed. The third axis carries no information in a
layered layout; it only costs legibility.

Two measured attempts were made in 0054 and are recorded so they are not
repeated: a near-frontal fit direction for flow mode, and a stronger 3D flow
charge to widen the cross-section. Together they moved the label count 8/22 →
9/22 → 11/22 and then stopped improving.

## What this needs is a design decision, not tuning

Options, none obviously right:

1. **Force 2D whenever flow is selected**, and make the mode toggle reflect it.
   Honest — a flow diagram is 2D — but it silently overrides a user's explicit
   3D choice, which is the kind of thing that feels broken even when correct.
2. **Offer flow only in 2D**: disable or hide the Flow toggle in 3D, with a
   reason shown. Least surprising, least clever, and closes the combination
   rather than fixing it.
3. **A different label strategy for ribbon layouts** — stagger labels along the
   cross-axis, lay them flat in the layer plane instead of billboarding, or
   alternate above/below the node. This is the only option that keeps 3D flow as
   a real view, and the most work.
4. **Use the third axis for something** — e.g. spread nodes within a layer along
   z by type or process, so the ribbon becomes a slab with room to breathe. This
   would make 3D flow mean something rather than being 2D flow with a camera
   angle.

Option 4 is the most interesting and the only one that would justify the
combination existing; option 2 is the cheapest honest answer. Decide
deliberately and record why.

## Acceptance Criteria

- [ ] A decision is made from the options above (or a better one) and the
      reasoning is recorded in the code, not only in this task.
- [ ] If 3D flow is kept: it shows a label count comparable to 2D flow (22/22 is
      the benchmark; anything below about 18/22 has not solved it) and reads as
      a directional flow when the camera settles.
- [ ] If 3D flow is closed off: the toggle communicates *why* rather than
      silently doing nothing, and switching to flow from 3D behaves predictably
      — no half-state where the badge says flow and the layout is force.
- [ ] Whatever is chosen, the four-way combination matrix (2D/3D × force/flow)
      has no state that is silently broken. That is the actual bar.
- [ ] Verified by screenshot at 1600×1000, maximised. Tests cannot judge this;
      0054 passed every spec while 3D flow was unreadable.
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## Notes

Sequence after task 0055 (label flicker), which also touches the declutter pass —
and note that 0055's hysteresis will change how many labels 3D flow shows, so
re-measure the 11/22 baseline before deciding this is still worth doing.

There is a real possibility the honest answer is option 2 and this task closes
cheaply. That is a fine outcome. Do not build option 3 or 4 because they are
more interesting; build them only if 3D flow earns its place, which it currently
does not.
