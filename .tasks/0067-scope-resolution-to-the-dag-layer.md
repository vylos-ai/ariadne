---
status: backlog
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase E: scope entity resolution to the DAG layer

## Description

Entity resolution is the repo's hardest open problem, and the tree/DAG model
shrinks its domain rather than growing it.

`docs/process-model.md` §5: **a tree node is a position in the process, not an
activity.** When two branches end in the same real activity, the position is
duplicated and the identity is shared via one `Activity` node in the DAG layer.
Duplication in the tree is therefore *correct*, and merging it would be a bug.

So resolution runs on the **DAG layer only** — `DataElement`, `Activity`, `Role`,
`System`. Tree positions are never candidates.

This also re-frames task 0047 (still open): "Refund customer" / "Process refund"
under-merging. Those are tree positions today. Under the new model the thing that
must merge is the `Activity` behind them, which is a smaller and better-defined
question than merging steps.

## Acceptance Criteria

- [ ] `resolve()` in `backend/app/ariadne/resolution.py` never merges `Process`,
      `Step` or `Decision` nodes, regardless of label similarity. Two identically
      named tree positions in different branches stay two nodes.
- [ ] `Evidence` is still never merged (existing behaviour).
- [ ] Merging an `Activity` correctly re-points every `instance_of` edge, so two
      positions that shared an identity still share it afterwards.
- [ ] `resolve()` output passes `validate()` — in particular the tree invariants
      survive resolution. The one-parent property must not be broken by a DAG
      merge re-pointing an edge.
- [ ] Task 0038's protections survive intact: a label-less node is **an absence
      of evidence for sameness, not evidence of sameness**, and the
      `_cluster_nodes` union-find must not chain one bad pairwise score into a
      collapse. Re-assert this at the cluster level, not just pairwise.
- [ ] Report before/after numbers against `gold_tree.json`. If baselines move,
      regenerate and explain rather than tuning to preserve them (task 0038).
- [ ] `uv run pytest && uv run ruff check . && uv run ruff format --check .`

## Notes

Depends on 0063, and on 0066 for meaningful before/after numbers.

Two anti-fixes recorded in task 0038 still stand and must not be reached for:
do **not** add keys to `_LABEL_KEYS` (treats the symptom), and do **not** tune
`_FUZZY_MATCH_THRESHOLD` to chase under-merging (trades one silent failure for
another).

Closes or supersedes task 0047 — say which, with reasoning.
