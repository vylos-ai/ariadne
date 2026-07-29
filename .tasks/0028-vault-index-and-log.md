---
status: done
priority: medium
owner:
created: 2026-07-28
updated: 2026-07-29
---

# Vault index.md + log.md

## Description

Adopted from Karpathy's "LLM Wiki" pattern
(https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f), which
notes that two special files carry most of the navigational weight in a
markdown knowledge base: a content-oriented `index.md` and a chronological
`log.md`.

The vault today (`src/ariadne/vault.py`) renders one file per node and nothing
else. There is no entry point — you cannot open the vault and see what is in
it, and neither can an agent doing retrieval over it. And there is no record of
how the graph got to its current state: which sources were ingested when, when
resolution last ran, what it merged.

Both files are **generated projections**, like every node page. Nothing here
makes markdown writable-back, and nothing here is LLM-written — that would
break the provenance boundary CLAUDE.md establishes. `index.md` is derived from
the graph; `log.md` is appended by pipeline runs.

## Acceptance Criteria

- [ ] `render_vault` also writes `index.md`: every node page listed as a
      `[[node-id]]` link with its label, grouped by node type, with per-type
      counts and a total. Deterministic and byte-identical for identical
      graphs, like the rest of the vault.
- [ ] `index.md` flags the two things worth looking at first: `Exception`
      nodes, and nodes with no evidence (same signals the UI surfaces).
- [ ] `log.md` is append-only and survives regeneration — `render_vault`
      must never truncate or rewrite existing entries, unlike node pages.
- [ ] Entries use a consistent, greppable prefix, e.g.
      `## [2026-07-28] extract | 3 sources -> 24 nodes, 28 edges`, so
      `grep "^## \[" log.md | tail -5` works.
- [ ] `ariadne extract` and `ariadne resolve` each append one entry recording
      what ran, over what input, and the resulting node/edge counts (and for
      resolve, how many nodes were merged).
- [ ] Timestamps are injected, not read from the clock inside `render_vault` —
      keep the renderer deterministic and testable.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Reuse `_all_nodes` and the existing `NodeType` iteration in `vault.py`, and
`_node_label` from `eval.py` (already the shared label helper used by
`web.py`). Do not duplicate label logic.

Explicitly out of scope, and deliberately so:

- **LLM-written prose on node pages.** Karpathy's wiki pages are LLM-authored
  synthesis. Ours are deterministic projections of a provenance-checked graph.
  Adding free prose puts ungrounded model text next to grounded facts with no
  visual or structural distinction — the one failure mode CLAUDE.md calls out
  as worse than having no graph. If prose is added later it needs its own
  Evidence-cited design, not a paragraph appended here.
- **Filing query answers back into the graph.** Wants the supersede/temporal
  model settled first (open question in CLAUDE.md).
- **A `lint` command.** Worth doing, but separate; `validate` already owns the
  provenance half of it.
