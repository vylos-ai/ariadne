---
status: todo
priority: high
owner:
created: 2026-08-06
updated: 2026-08-06
---

# The graph settles too slowly and too violently after the layout tuning

## Description

Reported by the project owner 2026-08-06, immediately after task 0054 landed:
**the whole graph is flickering again, "as we had it in the very first
version"**, with the suspicion that the physics are now far too sensitive.

This is distinct from task 0055, which is *labels* toggling during camera
motion. This report is about the graph itself.

**Resolved during the report: the owner confirmed minutes later that "it's gone
now."** That single fact reframes the whole thing and is why this is filed as
high rather than critical. Combined with the measurements below — zero movement
at rest, in every configuration tested — the defect is not a permanently
unstable view. It is the **settling period**: the graph now spends 7.4–9.2 s in
large-amplitude motion before coming to rest, and that transient is what reads
as flickering.

The settling contract from task 0050 is therefore *not* violated — rendering
does stop. What is wrong is how the view behaves on the way there, which no
task has ever specified.

## What was measured

The orchestrator tried to reproduce it before filing and **could not**, in three
configurations, on the gold graph at 1600×1000 in the rebuilt container:

| configuration | `settled` | frames sampled | frames with any node movement | max per-frame movement |
| --- | --- | --- | --- | --- |
| 2D flow, at rest | true | 90 | 0 | 0 |
| 3D force, at rest | true | 120 | 0 | 0 |
| 3D force, after selecting a node | — | 120 | 0 | 0 |

Node positions were byte-identical frame to frame. So in those states the
simulation is genuinely stopped, not merely slow.

These measurements initially looked like a failure to reproduce. With the
owner's "it's gone now", they are the opposite — they are the confirmation. At
rest the simulation is genuinely stopped; the motion the owner saw was real and
simply finite. A still screenshot cannot show it, which is why every check that
had been run on 0054 passed while the view misbehaved in motion.

## Hypotheses, in the order worth testing

1. **The settling period itself is now long and violent — now the leading
   explanation, effectively confirmed by the symptom disappearing on its own.**
   Charge went from
   d3-force's default −30 to −1400 (2D) / −900 (3D), and link distance from 30 to
   46. Nodes now travel much further before coming to rest, and settling takes
   7.4–9.2 s on 22 nodes. Eight seconds of large-amplitude motion on every load
   and every mode switch could easily read as "flickering" — and unlike the old
   behaviour, it is *energetic*. This is the leading candidate precisely because
   it is a direct consequence of 0054 and matches "physics are too sensitive"
   exactly. The remaining hypotheses below are kept only as things to rule out
   if reducing settling amplitude does not fully fix it.
2. **A reheat path that fires repeatedly.** 0054 added a guarded `reheat()`.
   Selection was verified not to reheat (`layoutVal` deliberately excludes it),
   but hover, drag, panel collapse, resize, filter changes and legend toggles
   were not each checked. A reheat on hover would produce continuous motion
   under a moving mouse and would be invisible to a scripted test.
3. **3D flow specifically** — the combination task 0056 already records as
   inadequate. If the owner's browser was left in 3D + flow, that is the least
   tested of the four states.
4. **A stale bundle or stale persisted state.** The owner's browser may hold
   different `localStorage` (mode/layout/maximised/panels) than the states
   measured, or a cached bundle. Cheap to rule out first.

## Acceptance Criteria

- [ ] **Watch a fresh load before changing anything**, in all four combinations.
      The symptom is the transient, so it is only visible in the first ~10 s
      after a load, a mode switch or a layout switch. The owner confirmed the
      view is fine once settled, so anything measured at rest is beside the
      point.
- [ ] Instrument all four combinations (2D/3D × force/flow) *during* settling as
      well as at rest, and under mouse movement, not just as static snapshots.
      The existing measurements only sampled at rest, which is exactly why they
      missed it.
- [ ] Audit every path that can reheat the simulation and record the full list
      with the reason each is justified. Any reheat driven by a purely visual
      change — hover, selection, legend, panel collapse — is a bug.
- [ ] If the cause is settling amplitude, reduce it *deliberately*: the goal is
      a layout that comes to rest quickly and calmly, not one that maximises
      spacing. Task 0054's spacing gains are worth keeping only to the extent
      they do not cost this. State the trade-off with numbers.
- [ ] The settling contract from task 0050 holds: the layout settles and
      rendering stops. If any of this work weakens that, it is the wrong fix.
- [ ] `prefers-reduced-motion` still wins, and under it the graph must arrive
      already settled — with stronger forces the warmup path deserves a
      re-check.
- [ ] A spec that samples node movement across the settling period and bounds
      both total travel and time-to-rest. Every current spec asserts the
      *settled* state and is therefore blind to how violently it got there.
- [ ] Verified by watching a fresh load, not only by measuring. The owner saw
      this within seconds of opening the view; that is the test.

## Notes

Task 0055 (label flicker during camera motion) is a *different* defect and both
can be true at once. Do not close one with the other's fix. If they turn out to
share a root cause, say so explicitly rather than quietly merging them.

Worth considering whether the two together mean the tuning in 0054 was pushed
too far. The spacing numbers improved a great deal (tightest surface gap 2.4 →
46.6 in 2D) and the screenshots looked better, but "looks better in a still
frame" and "behaves well in motion" are different tests, and only the first one
was applied. A gentler charge that settles in 3 s and spaces slightly less well
may be the better view.

Do not fix this by lengthening `cooldownTime` to hide motion, or by starting the
graph pre-settled without addressing why it moves so much — both hide the
symptom and leave the sensitivity in place for larger graphs, where it will be
worse.
