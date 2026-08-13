---
status: done
priority: high
owner:
created: 2026-08-06
updated: 2026-08-07
---

# 3D labels vary wildly in size and collide

## Description

Seen directly in a screenshot of the maximised 3D view at 1600×1000, gold graph,
after task 0052 tightened the camera fit. It is the most visible remaining flaw
in the view, and it is worst in exactly the configuration built for demos.

Labels are billboarded sprites positioned in world space, so their drawn size is
a function of distance to the camera. In a 3D layout that distance varies a lot
across the graph, and the result is that **"Order Mgmt System" and "Replacement
order" render several times the height of "Support" or "Send shipping label" in
the same frame**. The size carries no meaning — it says how near the node
happens to be to the camera, nothing about the node — but a viewer reads
large-and-bold as important. It actively misinforms.

Two things compound it:

- **Collisions.** "Warehouse" and "Ops Lead" overlap into an unreadable
  smear near the centre; "Create replacement order", "Handling a returned order"
  and "Manual reship handoff bottleneck" pile onto each other. The tighter fit
  from 0052 improved coverage and made this *more* apparent, not less.
- **Occlusion.** Nearby large labels are drawn over distant small ones, so the
  labels that win are the ones nearest the camera rather than the ones that
  matter.

The 2D view has none of this: labels there are uniform and readable, which is
the direct comparison worth looking at (2D and 3D screenshots of the same graph,
same viewport, same maximised layout).

This is not a regression from 0052 — 0052 improved the framing. It is the flaw
that framing revealed.

## Acceptance Criteria

- [x] Label size no longer encodes camera distance. Either render labels at a
      constant screen size (scale-invariant sprites, or an HTML/CSS overlay
      projected from world positions), or clamp the scale hard enough that the
      variation stops reading as emphasis.
- [x] Decide deliberately whether label size should encode *anything* — degree,
      node type, selection — and write the decision down. Node scale by degree
      already exists in 3D (task 0050); if size means something, it should mean
      one thing consistently, not two things by accident.
- [x] Overlapping labels are handled rather than left to collide. Options worth
      weighing, cheapest first: show labels only above a zoom threshold, only
      for the selected node and its neighbours, only for nodes above a degree
      threshold, or a real 2D collision/declutter pass. `LABEL_LIMIT = 250`
      already concedes labels stop being useful at density — this is the same
      problem at a smaller N.
- [x] Whatever is chosen must not make the graph *less* informative in the
      default reading task ("check a fact against its evidence" — task 0044).
      Hiding every label until hover would technically fix collisions and would
      be a worse view.
- [x] 2D label behaviour is unchanged. It is already correct, and this must not
      "unify" the two into something worse.
- [x] Verified by screenshot at 1600×1000, maximised, both modes, panels
      collapsed — the configuration the defect was found in. Tests cannot see
      this; only looking can.
      *Screenshotted twice. At the first attempt's 15px the labels read as
      secondary to the spheres, and several were unreadable where they crossed a
      node; sent back. At 20px with the baked halo they are legible and uniform,
      and coverage holds at 0.772 with 18/22 shown.*
      *Remaining known trade, deliberate: a label whose node sits behind a
      nearer sphere is still occluded by it — "Send shipping label" and
      "Inspect returned item" are visibly clipped. Depth testing was left on on
      purpose, because text from the back floating over the front is the more
      confusing failure. Revisit only if it bothers a real viewer.*
- [x] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## Notes

The task that made this visible is also the reason it matters: 0052's maximised
view is the demo view, and task 0050 recorded that demoing well is a real
requirement. A viewer's eye goes to the biggest text on screen, and right now
that text is chosen by camera proximity.

Test against something denser than the 25-node gold graph before declaring it
solved — the live extracted graph is 48 nodes, and the 1200-node spec from 0050
exists precisely to check the view survives density. A declutter rule that works
at 25 nodes and fails at 200 has not solved it.

Sprite scale is set where the label sprites are built in `GraphScene.tsx`; the
camera side lives in `camera.ts` (task 0052 rewrote the fit distance and derives
label padding from `getGraphBbox()`, so changing label sizing will interact with
that padding — check the fit still frames the graph afterwards).

## Closed, 2026-08-07

**Not a defect.** The project owner's verdict: label size was never a
complaint, and the 3D view reads fine as it is. The task was filed on the
orchestrator's own reading of a screenshot, not on a report.

The implementation (commit `d3aa7a9`) was reverted with task 0058, so
world-space sprites are back and size varies with camera distance again. That
is the accepted state. Closed and not to be reopened.
