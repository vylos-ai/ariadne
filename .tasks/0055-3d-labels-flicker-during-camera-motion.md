---
status: done
priority: high
owner:
created: 2026-08-06
updated: 2026-08-07
---

# 3D labels flicker on and off while the camera moves

## Description

Reported by the project owner 2026-08-06, immediately on using the 3D view:
labels disappear and reappear while orbiting or panning, which reads as flaky or
broken. 2D does not do it.

Caused by task 0053's declutter pass, not by the layout work in 0054. The owner's
diagnosis was correct.

**Mechanism.** The pass recomputes label visibility greedily from scratch on
every frame, with no memory of the previous frame's decision. As the camera
moves, projected label rectangles slide across each other, so a pair crosses the
overlap threshold in one direction and then the other, and the greedy ranking
resolves the tie differently from frame to frame. Nothing is wrong with any
single frame's answer; the sequence is what looks broken.

2D is unaffected because it does not declutter — it draws all 22 labels.

**Measured**, gold graph, maximised, 1600×1000, 3D:

- At rest: completely stable. 152 frames sampled, one distinct visibility set,
  zero changes. So this is purely motion-induced.
- Across a single scripted camera drag: **six labels changed state**, and the
  visible *count* stayed at 19 throughout. That is the telling number — labels
  are not dropping out under pressure, they are **swapping**, one hiding exactly
  as another appears. Churn at constant count is more distracting than a count
  that simply falls, because the eye catches motion where it expects stillness.

A scripted drag understates it. Interactive orbiting produces many more
intermediate frames and therefore many more opportunities to flip, which is why
the owner sees continuous flicker where the measurement shows a handful of
events.

## Acceptance Criteria

- [ ] Label visibility is temporally stable during camera motion. A label that is
      visible stays visible unless it is *clearly* occluded, and one that is
      hidden does not reappear on a marginal frame.
- [ ] Add hysteresis rather than tightening the threshold: separate
      show/hide thresholds so a label must overlap by a real margin before
      hiding, and clear by a real margin before returning. A single threshold
      cannot fix this — it just moves where the oscillation happens.
- [ ] Consider, and record the choice: deferring the recompute until the camera
      settles (debounced), so labels are stable *during* motion and re-resolved
      once. Cheaper than per-frame hysteresis and arguably better-looking, but it
      means the arrangement is briefly stale mid-orbit. Either is defensible;
      say which and why.
- [ ] A label that does change state should fade rather than pop, if that can be
      done without keeping the frameloop alive. **If a fade would prevent the
      scene settling, do not do it** — the settling contract (task 0050) outranks
      the polish, and a permanently rendering scene is a bug that happens to look
      smooth.
- [ ] 2D behaviour unchanged. It has no flicker because it has no declutter, and
      this must not "fix" 2D into having one.
- [ ] A spec that would have caught this: sample the visible label set across a
      sequence of camera positions and assert the number of visibility changes
      stays under a small bound. The existing specs only ever measured a single
      settled frame, which is exactly why a per-frame instability passed them.
- [ ] Verified by screenshot **and by watching the measurement**, not by a still
      image — a screenshot cannot show flicker. Use the frame-sampling approach
      above and report changes-per-second while orbiting, before and after.
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## Notes

**Sequence with task 0054.** 0054 (layout tuning) is in flight and edits the same
file. Do not start this until it lands, to avoid conflicting edits. 0054 will
also change how much labels overlap in the first place — better spacing means
fewer collisions means fewer flips — so re-measure after it lands before
choosing how aggressive the hysteresis needs to be. It may need less than it
looks like today.

Note task 0056: flow mode has been rejected by the owner, so 3D flow's label
count is no longer a constraint on this work.

Do not fix this by abandoning declutter and drawing every label. That reinstates
the collision problem 0053 fixed, and at 150 nodes it is far worse than flicker.

The introspection helper `window.__ariadneGraph.labels()` already returns
`{ id, visible, x, y, widthPx, heightPx }` per label, which is what makes this
measurable from a spec — the sampling loop used to characterise the bug is worth
keeping as the regression guard.

## Resolution, 2026-08-07 (task 0058)

**Closed by reverting the whole label pass, not by stabilising it.** The
owner's call: go back to the state before it. `frontend/src/components/Graph/*`
is now identical to commit `44ed864`, so 3D draws every label again, as 2D
always has.

**And the report named a second mechanism this task missed.** "They disappear
when they overlap with the node" is depth testing clipping a label behind a
nearer sphere -- not the greedy re-ranking analysed above. Both were real and
both are gone with the revert, but only one of them was ever diagnosed here.

So none of the acceptance criteria above were met on their own terms --
hysteresis was not added, the debounce was not weighed, no fade was built. They
were all answers to "how do we keep this pass and stop it oscillating", and the
question was withdrawn. Recorded rather than quietly deleted, because the
analysis is right and the work becomes live again the moment decluttering
returns.

**No spec survives from this.** A flip-counting spec was written and then
reverted with everything else, since `graph.spec.ts` went back to `44ed864` too.
The observation behind it is still the useful residue and is recorded here
rather than in code: every label spec 0053 shipped read a *single settled
frame*, which is exactly why a per-frame instability passed them all. Any future
label work needs a spec that samples across camera motion, or it will have the
same blind spot.

**The note above still stands as a warning**: drawing every label is worse than
flicker at 150 nodes. Nothing here refutes that; it is deferred, and
`LABEL_LIMIT` (250) is the only density guard left.
