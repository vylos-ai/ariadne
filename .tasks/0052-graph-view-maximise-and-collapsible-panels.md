---
status: in-progress
priority: high
owner: tdd
created: 2026-08-06
updated: 2026-08-06
---

# Graph view: maximise the canvas, collapse the side panels

## Description

Requested by the project owner 2026-08-06, after task 0050's 3D mode landed and
turned out to be the view worth looking at. The canvas is the product; right now
it is the smallest part of the screen.

Measured on a 1600×1000 viewport with the app sidebar expanded, the canvas gets
roughly **640×700** — under a third of the window. What takes the rest:

- `GraphView.tsx:322` — `lg:grid-cols-[15rem_1fr_22rem]`. The node list (15rem)
  and the evidence panel (22rem) are fixed columns that are always present, even
  when nothing is selected and the evidence panel reads "Select a node to see
  its facts".
- The same line caps height at `lg:h-[calc(100vh-19rem)]`. Nineteen rem of
  vertical space goes to the page title, the description line, the toolbar row,
  and the app footer.
- The app's own sidebar (already collapsible, and that part works).

## What is wanted

1. **A maximise mode for the graph** — the canvas fills the window, with only
   the side panels (and whatever minimal control affordance is needed) over or
   beside it. Think "presentation mode": this is what gets shown to a customer.
2. **Both side panels independently collapsible or hideable** — the process/node
   list on the left and the evidence panel on the right. Collapsing to a thin
   rail with an expand affordance is nicer than vanishing entirely, but hiding
   is acceptable if it is materially simpler; the owner said either is fine.
3. The two compose: maximised with both panels collapsed is the demo view, and
   it should be reachable in about two clicks.

## Also in scope: the graph does not fill the canvas it already has

Found while screenshotting the 3D view to ground this task. In 3D the graph
occupies roughly the middle third of the canvas, with labels overlapping in a
dense knot, while the outer two thirds are empty. 2D fits noticeably better.

The 3D `fitCamera` distance is too conservative (`camera.ts`, `FIT_DIRECTION`
and the fit-distance calculation from task 0050). Giving the canvas more pixels
without fixing this just yields a larger mostly-empty rectangle, which is why it
belongs here rather than in its own task.

Related and necessary anyway: **the camera must refit when the canvas resizes.**
Collapsing a panel changes the canvas size, and a view that keeps its old
framing after the container grows will look broken in exactly the moment this
feature exists to improve.

## Acceptance Criteria

- [ ] The graph canvas can be maximised to fill the window, and restored. The
      state persists across a reload, like the 2D/3D mode does
      (`localStorage`, task 0050 set the pattern).
- [ ] The left (node list) and right (evidence) panels can each be collapsed or
      hidden independently, in both normal and maximised layouts.
- [ ] Collapsing a panel or maximising **refits the camera** to the new canvas
      size, in both 2D and 3D. No stale framing, no graph drifting off-centre.
- [ ] The 3D fit distance is corrected so the graph fills the canvas comparably
      to how 2D does. Judge this on a screenshot at a real viewport size, not by
      reasoning about the maths.
- [ ] Vertical space is reclaimed in the maximised layout — the page title,
      description and footer should not be eating the canvas when the point of
      the mode is to see the graph.
- [ ] Selection, pins, filters, legend state and the 2D/3D mode all survive
      maximising, restoring, and collapsing a panel. Task 0050 established that
      switching modes must not lose selection; the same applies here.
- [ ] Keyboard: `Escape` leaves maximised mode. Anyone who has used a fullscreen
      view will try it.
- [ ] Playwright coverage for maximise/restore, each panel collapsing, and
      persistence across reload. Assert on layout state and canvas size, never
      pixel coordinates (task 0044's reasoning, still true).
- [ ] `bun run lint`, `bun run build`, `bun run test` pass with the stack up.

## Notes

**Look at it.** The `tdd` subagent has no browser tools, which is why task 0050
shipped visually unverified — a limitation of the agent, not of the project.
Screenshots via the Playwright MCP tools are available to the orchestrator, and
this task in particular is a layout change where "the tests pass" says almost
nothing about whether it is right. Take a screenshot at 1600×1000 before and
after, with panels open and collapsed, and in both 2D and 3D.

Do not use the browser's native Fullscreen API as the primary mechanism — it
hides the app chrome entirely, needs a user gesture, and behaves differently
across browsers and in Playwright. A CSS/layout maximise inside the app is more
predictable and is what "only the sidebars" implies. Offering native fullscreen
*additionally* is fine, but it is not the feature.

The evidence panel is the trust boundary made visible (CLAUDE.md: provenance is
first-class). Collapsing it must stay obviously reversible — a demo view that
makes it hard to get back to "show me the evidence" would undercut the thing
that makes this graph worth trusting.
