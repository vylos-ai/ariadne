---
status: backlog
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# UI: process filter + process landscape view

## Description

Once the graph holds every process a company runs (tasks 0029, 0030), the
current UI stops working. The raw view draws every node at once; at 24 nodes
that is a graph, at 2000 it is a hairball. And the sidebar groups by node type,
which answers "show me all Roles" but never "show me the returns process".

Two additions, both projections of the same graph, consistent with the framing
in task 0027: the graph is the source of truth, every view is generated.

1. **Process filter** — scope any existing view to one process (or several).
   Subsetting the graph is the primary act of navigation once there is more
   than one process in the store.
2. **Process landscape** — a third view, zoomed out one level: each `Process`
   is a single node, and processes are connected where they *share* a `Role`,
   `System` or `DataObject`. This is the "complete overview of all business
   processes" picture, and it is the one thing no per-process diagram can show.
   It is also the strongest argument for the whole approach: it is only
   possible because shared nodes were deliberately left unscoped in 0029.

## Acceptance Criteria

- [ ] A process selector in the UI listing every `Process` node with its member
      count, plus "All processes". Selection persists across node selections in
      a session, like the 0027 view switcher (`sessionStorage`).
- [ ] Selecting a process filters the raw view to that process's members
      (via `part_of`) **plus** the shared `Role`/`System`/`DataObject`/`Policy`
      nodes those members touch. Shared nodes appear in every process they
      participate in — that is the point, not a bug.
- [ ] Shared nodes are visually marked as shared when a single process is
      selected, so it is obvious the node also lives elsewhere. Clicking through
      to see which other processes reach it works from the detail panel.
- [ ] The filter composes with the existing per-type toggles rather than
      replacing them; `Evidence` stays hidden by default.
- [ ] `Process flow` (mermaid) renders the selected process only. With "All
      processes" selected and more than one process present, it must not render
      every process into one flowchart — say so in the UI instead.
- [ ] A `Process landscape` view in the switcher: one node per `Process`, edges
      where two processes share a node, edge weight/label showing how many nodes
      they share. Clicking a process selects it and switches to the raw view
      scoped to it.
- [ ] The landscape view is honest about isolated processes — a process sharing
      nothing still appears, rather than being dropped for having no edges.
- [ ] Reuse the `graph.js` renderer for the landscape rather than writing a
      second layout engine. It already does layout, pan/zoom, drag, selection
      and legends; the landscape is a different *input graph*, not a different
      renderer.
- [ ] Decide deliberately where the landscape graph is computed. Preference:
      derive it client-side from `/api/graph`, which already returns everything.
      If the shared-node computation turns out to belong on the server, add a
      dedicated endpoint rather than widening `/api/graph`'s response shape.
- [ ] Still no new runtime dependency, no CDN, no build step. Works offline,
      light and dark, at laptop window size.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Python-side test coverage stays honest the same way 0027 kept it: assert what
the API returns (processes, `part_of` edges, and the shared nodes reachable from
each process) rather than building a browser harness. The gold fixture will have
exactly one process after 0029, which is not enough to exercise a landscape —
add a small **two**-process fixture for these tests rather than bending the
Phase 0 gold graph, which is a reference artifact for extraction quality and
should not grow features to suit the UI.

`web.py::get_graph` already returns every node and edge with `evidence_ids` and
a dynamically-computed `counts` map, so no API change is expected for the filter.
Verify rather than assume — same instruction as 0027, same reason.

Performance is a real consideration here and not premature: `graph.js::layout`
is O(n²) per iteration for 400 iterations, fully synchronous on the main thread.
That is fine at 24 nodes and will not be fine at a whole company's graph. The
process filter is itself the main mitigation — it keeps the drawn subset small.
If the *unfiltered* view needs to stay usable at scale, that is a separate task
(spatial partitioning, or capping the drawn set with an explicit notice); do not
silently truncate the node set here. Task 0032 replaces the synchronous solve
with an incremental tick loop, which removes the freeze even where it does not
remove the O(n²).

Out of scope: editing process membership from the UI, and any human-in-the-loop
correction workflow. Both need the review-surface design that CLAUDE.md defers to
Phase 5.
