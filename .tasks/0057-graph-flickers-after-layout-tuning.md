---
status: done
priority: high
owner:
created: 2026-08-06
updated: 2026-08-07
---

# The graph settles too slowly and too violently after the layout tuning

## Description

Reported by the project owner 2026-08-06, immediately after task 0054 landed:
**the whole graph is flickering again, "as we had it in the very first
version"**, with the suspicion that the physics are now far too sensitive.

This is distinct from task 0055, which is *labels* toggling during camera
motion. This report is about the graph itself.

**It recurs.** The owner reported it, then "it's gone now", then minutes later
"and flickering is back". That sequence is the single most useful fact here and
it rules out the comfortable explanation:

- **Not** a one-off settling transient. A transient does not come back on a page
  nobody reloaded.
- **Not** reproducible at rest by measurement — see the table below, three
  configurations, zero node movement across 90–120 frames each.

Something re-excites the simulation (or re-renders it) *after* it has settled,
intermittently, in a way that scripted sampling at rest does not catch. That is
a settling-contract concern (task 0050) and the reason this stays high rather
than being downgraded to polish.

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

Node positions were byte-identical frame to frame in every state sampled. So the
measurement window is wrong, not the report: whatever re-excites the graph did
not happen during those windows. Any investigation must run *long*, and while a
human is actually interacting, rather than sampling a quiet 2–4 s.

This is also why every check on 0054 passed. Specs and screenshots alike observe
the settled state; none of them watch it over time.

## Hypotheses, in the order worth testing

1. **A reheat path that fires intermittently after settling — now the leading
   candidate, because the symptom recurs.** 0054 added a guarded `reheat()`,
   and 0052 added a refit on canvas resize driven by `useThree().size`. A
   ResizeObserver that fires spuriously, a hover handler, or any effect whose
   dependencies change on a purely visual update could restart the simulation.
   Worth suspecting most: anything that runs on mouse movement, since the owner
   sees this while using the view and the scripted tests never move a mouse.
   Selection was checked and does not reheat; nothing else was.
2. **The settling period is long and violent.** Charge went from
   d3-force's default −30 to −1400 (2D) / −900 (3D), and link distance from 30 to
   46. Nodes now travel much further before coming to rest, and settling takes
   7.4–9.2 s on 22 nodes. Eight seconds of large-amplitude motion on every load
   and every mode switch could easily read as "flickering" — and unlike the old
   behaviour, it is *energetic*. This is the leading candidate precisely because
   it is a direct consequence of 0054 and matches "physics are too sensitive"
   exactly. The remaining hypotheses below are kept only as things to rule out
   if reducing settling amplitude does not fully fix it.
   This explains an energetic first ~8 s but not recurrence, so it is now a
   contributing factor rather than the whole story.
4. **3D flow specifically** — but note task 0056: flow mode is now rejected
   outright, so if this only happens in flow it may vanish with the feature.
5. **A stale bundle or stale persisted state.** The owner's browser may hold
   different `localStorage` (mode/layout/maximised/panels) than the states
   measured, or a cached bundle. Cheap to rule out first.

## Acceptance Criteria

- [ ] **Reproduce it with a long, interactive observation before changing
      anything** — minutes, not seconds, with a mouse actually moving over the
      view. Log every simulation restart with a stack trace and find out what
      re-excites it. Short at-rest sampling has already been tried and shows
      nothing; repeating it will waste the session.
- [ ] Get the owner's exact configuration when it happens — mode, layout,
      maximised, panels — since three states measured clean.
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

## Resolution, 2026-08-07 (task 0058)

**Closed by reverting the cause rather than diagnosing it.** The owner chose to
revert commit `4544a94` whole, which removes the tuning hypothesis 2 named --
charge is back to d3-force's stock −30 from −1400/−900, link distance back to 30
from 46. The 7.4–9.2 s energetic settle it describes is gone with it.

**This closes the task without answering its central question.** The report's
sharpest observation -- that the flicker *recurred* on a page nobody reloaded,
which no settling transient can explain -- was never reproduced and never
explained. Hypothesis 1 (an intermittent reheat path) was never audited. If
flickering comes back on a graph that is manifestly at rest, reopen this: the
reheat audit in the acceptance criteria is still the right first move, and
scripted at-rest sampling is still the wrong one.

What was measured after the revert, 1600×1000, gold graph, 3D: `settled: true`
with node positions static across sampling. That is the same clean result the
table above already reported, so it confirms nothing new about recurrence --
stated plainly rather than dressed up as a fix.

One further data point from the owner: his first look after the revert still
showed the old behaviour, and a hard reload fixed it. Hypothesis 5 (a stale
cached bundle) was therefore live at least once during this episode, and is
worth ruling out first if the report ever returns.
