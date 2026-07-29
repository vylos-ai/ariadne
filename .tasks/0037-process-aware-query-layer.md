---
status: todo
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Process-aware query + MCP traversal

## Description

The graph is built to be walked by an AI agent; the browser UI exists so humans
can spot-check it. That makes `query.py` and the MCP tools the primary
consumption surface, not a convenience layer — and they have no idea processes
exist.

Task 0029 added `Process` and `part_of`. Task 0030 makes extraction produce them
at scale. But `query.py` branches only on *edge* type (`_DOWNSTREAM_EDGE_TYPES =
{TRIGGERS, PRODUCES}`) and is otherwise entirely node-type-agnostic, and the
five MCP tools (`find_nodes`, `describe`, `walk`, `path`, `what_happens`) expose
nothing process-shaped. So once one store holds a company's processes rather
than one process, an agent cannot answer the questions the product exists to
answer:

- "Which process does this step belong to?"
- "Show me the returns process" — every step in it, and nothing from the others.
- "Which processes touch SAP?" / "Which processes does the Returns Clerk appear
  in?" — the cross-process questions that were the whole reason `Role`, `System`,
  `DataObject` and `Policy` were deliberately left unscoped in 0029.
- "What processes exist here at all?"

Worse, the existing tools become quietly misleading rather than merely
incomplete. `walk` and `what_happens` follow `triggers`/`produces` across the
whole store, so a walk that reaches a shared `System` can wander into a
different process entirely and present the result as one continuous flow. An
agent has no signal that a boundary was crossed. That is exactly the
"authoritative-looking but wrong" failure CLAUDE.md calls worse than no graph.

This task closes that gap. It is deliberately sequenced **before** the UI work
in 0031, because the agent path outranks the human path.

## Acceptance Criteria

- [ ] `query.py` gains process-aware functions. Suggested shape, adjust if the
      code argues otherwise:
      - `processes(store)` — every `Process` node with its member count.
      - `process_of(store, node_id)` — the `Process` nodes a node belongs to via
        `part_of` (plural: multi-process membership is legal, see 0029).
      - `process_members(store, process_id)` — the members, and separately the
        shared `Role`/`System`/`DataObject`/`Policy` nodes they touch. Keep the
        two distinct in the result; conflating them loses the shared/scoped
        distinction that makes cross-process questions answerable.
      - `processes_touching(store, node_id)` — for a shared node, which
        processes reach it. This is the cross-process question and the one with
        no workaround today.
- [ ] `walk` and `what_happens` gain an optional process scope. When scoped,
      traversal must not leave the process's members.
- [ ] **Unscoped traversal that crosses a process boundary says so.** This is the
      important criterion, not an optional nicety: when a walk moves between
      nodes belonging to different processes, the result must carry that signal
      so an agent can tell a single flow from a stitched-together one. Silence
      here is the failure mode described above.
- [ ] Every new capability is exposed as an MCP tool in `mcp_server.py`, with
      tool descriptions written for an agent deciding which tool to call — the
      existing five set the standard, match it.
- [ ] `find_nodes` results indicate process membership, so an agent searching
      "refund" in a many-process graph can tell which process each hit is in.
- [ ] Behaviour is sane on a graph with **no** `Process` nodes at all — every
      existing `.json` fixture and any store predating 0029. Nothing may start
      requiring processes to exist; unscoped behaviour stays exactly as today.
- [ ] Nodes with no `part_of` (shared types, and steps extraction failed to
      attribute) are handled explicitly rather than by accident. An
      unattributed step is a real and expected state, not an error.
- [ ] A multi-process test fixture, small and hand-built, with two processes
      sharing at least one `Role` and one `System`. The Phase 0 gold graph stays
      single-process — it is a reference artifact for extraction quality and
      must not grow features to suit the query layer. Task 0031 will need the
      same fixture; build it here and reuse it there.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Traversal stays in Python. Do not push any of this into SQL — `query.py` owns
traversal deliberately (CLAUDE.md, and restated in task 0035), and the store is
a key/value shape with `type` as bare text precisely because it is not a query
engine.

`query.py` imports `_all_nodes`/`_all_edges`/`_node_label` from `eval.py` and
`labels.py`. Reuse them; do not add a sixth copy of the
`for t in NodeType: store.by_type(t)` idiom.

`mcp_server.py::_node_to_dict` emits `type` as a plain string and one hardcoded
flag (`is_evidence`). Follow that pattern for any process field rather than
inventing a richer node representation.

Watch the cost of `processes_touching`: the obvious implementation walks every
`part_of` edge per query. Fine at demo scale, and premature to optimise — but
if it needs an index, build it in Python in `query.py`, not as a database
concern.

Out of scope: process-to-process relationships (which process hands off to
which — needs 0030's real output to design against), subprocess hierarchy, and
anything in the browser UI (task 0031 consumes this layer, it does not extend
it).
