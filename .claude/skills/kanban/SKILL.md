---
name: kanban
description: Display the project kanban board showing task status
user_invocable: true
---

# /kanban

Show the current state of the project task board.

## Instructions

1. Run `uv run --group agents python scripts/kanban.py --simple` from the repo root to get the plain-text board
2. Present the output to the user
3. Briefly summarize: how many tasks in each column, any critical-priority items

If the command fails with a missing dependency, the agent tooling group is not installed — tell the user to run `uv sync --group agents`.
