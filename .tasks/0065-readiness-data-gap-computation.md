---
status: done
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase C: compute data gaps and automation readiness from the graph

## Description

This is the payoff of the tree/DAG model and the reason it was worth re-modelling
for. `docs/process-model.md` §6 is the specification.

Nothing here is extracted or asserted by a model. Given a graph, the answer is
**computed** from structure: for each `Decision`, collect the `DataElement`s its
predicate references, walk `derived_from` and `sourced_from` transitively, and
classify where each chain terminates.

| Class | Meaning |
| --- | --- |
| `system-backed` | Some chain terminates at a `System`. Machine-readable today. |
| `human-only` | Terminates only at `Role`s. Exists, but only in someone's head. |
| `unsourced` | Terminates nowhere. A genuine data gap. |

A decision is automatable when every element it reads is `system-backed`.

The three-way split matters and is not the obvious two-way one: collapsing
"we have this data" with "a human has this data" destroys the entire question.
That distinction is what a consultant shadowing a process is actually looking
for.

Pure module, no LLM, no I/O, deterministic. It is testable against
`backend/tests/fixtures/returned_order/gold_tree.json` exactly because it is.

## Acceptance Criteria

- [x] `backend/app/ariadne/readiness.py` exposes a function taking a `GraphStore`
      and returning, per `Decision`: the elements its predicate reads, each
      element's class, and the terminal `Role`/`System` nodes it rests on.
- [x] Classification is transitive through `derived_from`, and cycle-safe — a
      cyclic `derived_from` chain must not hang or blow the stack. (`validate`
      reports such a cycle, but `readiness` may be handed an unvalidated graph.)
- [x] Predicate leaves are collected from the **whole** expression tree,
      including nested `and`/`or` arms — not just the top level.
- [x] Against `gold_tree.json`, the results are exactly:
      - `decision-item-passes-inspection` → **blocked**, on `data-tags-present`,
        `data-item-worn`, `data-item-damaged`, all `human-only` resting on
        `role-warehouse`
      - `decision-customer-resolution` → **automatable**, reading
        `data-customer-resolution-preference`, `system-backed` on
        `system-returns-tracker`
      These are the numbers a human reading the three source transcripts agrees
      with; they are the test.
- [x] A graph-wide report of every non-`system-backed` `DataElement`, whether or
      not a decision reads it. On `gold_tree.json` that must additionally surface
      `data-received-size` as `human-only` on `role-customer` — the element that
      explains why nobody in the source thread can say whether the picking error
      was ops or the warehouse.
- [x] Falsification: deleting a `sourced_from` edge from the fixture in a test
      turns a `system-backed` element `human-only` or `unsourced`, and the change
      propagates to the decision that reads it. A readiness module that cannot
      change its answer is not computing anything.
- [x] A `gaps` CLI command in `backend/app/ariadne/cli.py`, in the style of the
      existing `validate` and `query` commands.
- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .`

## Notes

Nothing this module computes is ever written back into the graph
(`docs/process-model.md` §6). The graph says what *is*; readiness says what
follows. Storing `automation_ready` on a node would put an opinion behind the
evidence boundary where it would look like a fact.

Out of scope: any UI. Phase F decides how this surfaces.

**Implementation note (2026-08-17).** `predicate_element_ids` moved from
`validation.py` (where it was private) into `schema.py`, so `validation` and
`readiness` read the predicate tree the same way rather than twice. The
predicate is the model's only structural link between the tree and the DAG, so
the walker belongs with the model.

**Left open, deliberately.** A `Decision` carrying *no* predicate reads no
elements, and "automatable when every element it reads is `system-backed`" is
then vacuously true, so it reports `automatable`. That is the literal reading of
`docs/process-model.md` §6 and no criterion here rules on it. `validate` already
reports a missing predicate as a `decision_predicate` violation, so the case is
not silent; it is recorded rather than resolved by guess.
