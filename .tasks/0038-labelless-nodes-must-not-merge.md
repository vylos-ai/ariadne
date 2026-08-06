---
status: done
priority: critical
owner:
created: 2026-07-29
updated: 2026-08-06
---

# Label-less nodes must never merge

## Description

Found by the first live extraction run against a real model (2026-07-29, three
Phase 0 fixture documents, `anthropic:claude-opus-4-8`). Entity resolution
**destroyed the graph**: 67 nodes collapsed to 31, and within that,

| type | before | after |
|---|---|---|
| ProcessStep | 22 | **1** |
| Exception | 6 | 1 |
| Decision | 3 | 1 |
| DataObject | 4 | 1 |

Twenty-two distinct process steps became one node whose `properties` are a
mash-up of unrelated steps (`description` from one, `performer` from another,
`channel`, `reason`, `example` from others). That is not deduplication, it is
silent data loss — and every merged step's provenance now points at a node that
describes something else.

Root cause is in `src/ariadne/labels.py::_label_similarity`:

```python
if not a or not b:
    return 1.0 if a == b else 0.0
```

**Empty-vs-empty scores 1.0.** The docstring states this deliberately, so it is
a considered decision rather than an oversight — but under `_cluster_nodes`'
union-find it is catastrophic. The extracted steps carried `description`,
`performer` and `note` but no `name`, and `_LABEL_KEYS` only checks
`name`/`label`/`summary`/`source`, so every one of them resolved to `""`. Every
empty-vs-empty pair scored 1.0, every pair "matched", and transitive clustering
swept all 22 into a single cluster.

Reproduced directly — two entirely unrelated steps:

```
label(a)='' label(b)=''
similarity = 1.0
labels_match = True
```

Roles survived (8 → 8) precisely because they *had* names. The three `Process`
nodes did not merge because their names were real but lexically distant. So the
failure is inverted from what you would want: it over-merges exactly the nodes
it knows nothing about, and under-merges the ones it can actually compare.

**The whole test suite is green and cannot catch this.** Every fixture node has
a `name`, so the empty-label path is never exercised. Task 0030's tests were
honest — they simply could not reach this. It took real model output.

Task 0039 makes extraction more likely to emit a label. That is worth doing, but
it is **not** a fix for this: it reduces how often label-less nodes appear
without changing what happens when one does. This defect must be fixed on its
own terms.

## Acceptance Criteria

- [x] Two nodes that both lack a resolvable label **never** merge. A missing
      label is an absence of evidence for sameness, not evidence of sameness.
- [x] `_label_similarity`'s empty-vs-empty case is changed deliberately and its
      docstring updated to say why — it currently documents the old behaviour as
      intentional, so leaving that text in place would mislead the next reader.
- [x] Check every caller before changing shared code. `_label_similarity` and
      `_labels_match` are used by **both** `resolution.py` and `eval.py`
      (`_match_nodes`). Confirm what the change does to eval matching and to the
      committed baseline metrics; if the baselines move, regenerate them and
      report what moved and why rather than tuning to preserve the old numbers.
- [x] A regression test that would have caught this: two `ProcessStep` nodes
      with disjoint properties and no `name` must survive `resolve()` as two
      nodes. Assert on node count *and* that the survivors' properties were not
      union-merged.
- [x] A test at the `_cluster_nodes` level covering the transitive case — N
      label-less nodes of the same type must produce N clusters, not one. The
      union-find chain is what turns one bad pairwise score into total collapse,
      so cover it explicitly rather than trusting the pairwise test.
- [x] `validate` reports a non-`Evidence` node with no resolvable label. It is
      a real provenance and usability problem independently of merging: such a
      node cannot be named in the vault, the UI, or a query result. Report it,
      do not raise — a partially-labelled graph is a normal intermediate state
      (task 0036 made partial graphs expected).
- [x] Re-run the live extraction + resolve over the three fixture documents and
      confirm the ProcessStep count survives resolution. This is the check that
      actually matters; the unit tests only prove the mechanism.
- [x] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

**2026-08-06 — done.** `_label_similarity`'s empty branch returns `0.0`,
`validate` reports `missing_label`, and the regression + transitive
`_cluster_nodes` tests are in. Baselines did not move — all 25 gold-graph nodes
carry labels, so the empty path is never taken there.

**Live run, 2026-08-06** (same three fixture documents, run jointly with task
0039 since 0039 changed what extraction emits). The collapse is gone:

| type | 0729 before → after | 0806 before → after |
|---|---|---|
| ProcessStep | 22 → **1** | 19 → **17** |
| Exception | 6 → 1 | 4 → 4 |
| Decision | 3 → 1 | 3 → 2 |
| DataObject | 4 → 1 | 3 → 3 |
| **total** | 67 → 31 | 56 → 48 |

Seventeen distinct, individually-named steps survive where one mash-up node used
to be, and the merges that did happen are plausible rather than indiscriminate.
Zero unlabelled nodes in the extracted graph, so the empty-label path was never
even reached — 0039's contract held on the first live attempt.

Two follow-ups the run surfaced, both filed rather than fixed here:
- Under-merging persists and is now the visible failure — `Refund customer` /
  `Process refund`, `Record decision in Returns Tracker` / `Update Returns
  Tracker row`, and the `Role` duplicates noted below. Task 0047.
- `validate` reported two new `part_of_bad_source` violations: extraction
  emitted `part_of` from `Policy` nodes, which the schema forbids. Task 0048.

Do **not** fix this by adding more keys to `_LABEL_KEYS`. That treats the
symptom: the next node type or prompt change reintroduces it, and a graph that
silently merges unrelated steps is the single worst failure this system can have
— it produces a confident, authoritative-looking graph that is wrong, which
CLAUDE.md calls out as worse than having no graph at all.

Consider whether `_node_label` should distinguish "no label" from "empty label"
at its own boundary (returning `None` rather than `""`) so callers cannot treat
the two the same by accident. That is a slightly wider change; weigh it against
YAGNI, but the current `str` return is what makes the bug easy to write.

Worth checking while in here, though **out of scope** unless trivially related:
resolution left obvious `Role` duplicates unmerged in the same run — `Dave`,
`Ops`, `ops-lead`, `Ops (Marcus/Dave)` all survived as separate nodes, as did
`Priya` / `Warehouse (Priya)` / `Warehouse`. That is the *under*-merging half of
the same live run and needs its own investigation with real data; do not tune
`_FUZZY_MATCH_THRESHOLD` here to chase it, because that would trade one silent
failure for another.

Sequenced before task 0031. A UI process filter and landscape view built on a
graph that collapses its own steps would be showing a confident picture of
nothing.
