---
status: todo
priority: high
owner:
created: 2026-08-13
updated: 2026-08-13
---

# Teach the kanban board the `blocked` status

## Description

Adopting the agents-template's updated development strategy (2026-08-13) added a
sixth task status, `blocked`, and CLAUDE.md now documents it. `scripts/kanban.py`
does not know it yet, so the docs currently describe a state the board cannot
show.

`blocked` exists because the `tdd` subagent is now instructed to **stop rather
than guess**, and two of its four report outcomes need somewhere to go:

| Report | Status |
| --- | --- |
| Success | `review` |
| **Blocked on spec** — acceptance criteria missing, vague, or contradictory | **`blocked`** |
| **Disputed test** — an existing test encodes an assumption the agent believes is wrong, left failing | **`blocked`** |
| Failure — ordinary red | `in-progress` |

Without the column these land back in `in-progress`, which is exactly the state
that says "an agent is working on this" — so a task waiting on a human decision
would be indistinguishable from one being actively worked, and the board would
quietly under-report the thing the new workflow exists to surface.

`blocked` is entered from `in-progress` and exits back to `in-progress` once the
human resolves it. `owner` is cleared on entry: nothing is working on it.

## Current state

```python
# scripts/kanban.py:12
STATUSES = ["backlog", "todo", "in-progress", "review", "done"]
OWNER_STATUSES = {"in-progress", "review"}
```

`OWNER_STATUSES` is the set of columns that display an owner, and `blocked` is
deliberately **not** one of them.

## Acceptance Criteria

- [ ] `blocked` is a recognised status, ordered between `in-progress` and
      `review` — it is a detour out of `in-progress`, not a stage after review.
- [ ] A task with `status: blocked` renders in its own column on both the plain
      `--simple` board and the TUI, and is not silently dropped or bucketed into
      `backlog` as an unknown status.
- [ ] `blocked` shows no owner, consistent with `owner` being cleared on entry.
- [ ] Counts and any totals include blocked tasks.
- [ ] `uv run pytest`, `uv run ruff check .` and `uv run ruff format --check .`
      pass.

## Notes

Tests live in `tests/test_kanban.py`. Check how an *unrecognised* status is
currently handled before changing anything — if unknown statuses are silently
dropped, that is worth a test of its own, since it is the failure mode this task
is preventing.

The TUI is textual; drive it with `run_test()` / `Pilot` rather than asserting on
rendered strings where practical.
