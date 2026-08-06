---
status: todo
priority: high
owner:
created: 2026-08-06
updated: 2026-08-06
---

# Resolution under-merges obvious duplicates

## Description

The other half of the 2026-07-29 live run, and now the *visible* failure: with
task 0038 landed, resolution no longer destroys the graph — it simply does too
little. The 2026-08-06 live run over the three Phase 0 fixture documents
(`anthropic:claude-opus-4-8`, 56 nodes → 48 after `resolve()`) left clear
duplicates standing.

`ProcessStep`, describing the same activity from two source documents:

- `Refund customer` / `Process refund`
- `Log the return in RMA sheet` / `Record decision in Returns Tracker` /
  `Update Returns Tracker row`
- `Email prepaid return label to customer` / `Send prepaid shipping label`
- `Send denial email to customer` / `Email customer with denial reason`
- `Ship size L replacement` / `Reship correct item`

`Role`, carried over from the 0729 run and still unmerged: `Dave`, `Ops`,
`ops-lead`, `Ops (Marcus/Dave)`; and `Priya` / `Warehouse (Priya)` /
`Warehouse`.

These are exactly the pairs a human reads as obviously the same. They survive
because `_label_similarity` is `difflib.SequenceMatcher` over normalized
strings, and `Refund customer` vs `Process refund` is lexically distant despite
being semantically identical — the words are reordered and the verb differs.
Character-ratio similarity cannot see that.

Note the shape of the failure, because it constrains the fix: this is not one
threshold set slightly too high. `Refund customer` / `Process refund` scores far
below 0.85, and low enough that it also falls under `AMBIGUITY_FLOOR`, so it
never even reaches the LLM adjudicator that exists precisely to judge cases
lexical matching cannot. Lowering the threshold to catch it would sweep in
genuinely distinct steps — and task 0038 is the standing reminder of what
over-merging costs. **Do not tune `_FUZZY_MATCH_THRESHOLD` to chase these.**

The more promising direction is routing: the adjudicator is the component that
can actually judge semantic sameness, and the current gating means it is asked
about the narrow lexical middle band rather than the cases where it would help.
Consider what should make a pair *adjudicable* — same type, same process, shared
neighbours, overlapping evidence — rather than lexical proximity alone.
Structural signal is available and unused: two steps that consume the same
`DataObject`, are `part_of` the same `Process`, and are `owned_by` the same
`Role` are far more likely the same step than two lexically similar strings are.

## Acceptance Criteria

- [ ] Investigate with the real data before changing anything. Record the actual
      `_label_similarity` scores for the duplicate pairs listed above, and for a
      control set of pairs that must **not** merge. Any proposed rule is judged
      against both lists, not just the ones it is meant to catch.
- [ ] `_FUZZY_MATCH_THRESHOLD` is not lowered as the fix. If the investigation
      concludes it genuinely is mis-set, that is a finding to argue explicitly
      with the control set as evidence, not a default.
- [ ] Decide and write down what makes a pair reach the adjudicator. Whatever
      the rule, state the reasoning in the code — this is the second time the
      gating has been load-bearing.
- [ ] Structural signal (shared `part_of` process, shared neighbours, shared
      evidence) is evaluated as a candidate — either used, or ruled out with a
      reason recorded.
- [ ] Tests covering both directions on fixture-derived data: the duplicate
      pairs above merge, and a control set of distinct steps stays distinct.
      Both halves are required; a test suite that only proves merging happens is
      how task 0038 shipped.
- [ ] Eval baselines regenerated if they move, with what moved and why reported
      rather than tuned away.
- [ ] Re-run the live extraction + resolve over the three fixture documents and
      report the before/after node counts per type, as task 0038 did.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

The `Role` duplicates may be a different problem from the `ProcessStep` ones and
worth separating: `Dave` vs `Ops (Marcus/Dave)` is not two spellings of one
entity, it is a person and a team that contains them. Merging those would be
wrong; the right answer may be an edge, not a merge. Do not force both under one
rule without checking.

`--adjudicate` is off by default and spends API credits. Whatever routing rule
lands, the default path must stay useful without it — an SMB self-hosting this
should not need an LLM budget to get sane resolution.

Sequenced with task 0037 in mind: process-aware query work assumes the graph's
steps are the real steps. Duplicates make every downstream count wrong.
