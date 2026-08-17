---
status: done
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase A: hand-build the returned-order case as a process tree over a data DAG

## Description

The graph is being re-modelled. Control flow becomes a **tree** (`Process`,
`Step`, `Decision`); data and resources become a **DAG** (`DataElement`,
`Activity`, `Role`, `System`); the two layers are joined by decision predicates
that reference data elements by id.

The reframe that makes the tree honest: most apparent control-flow loops are not
process iteration, they are *predicate evaluation*. "Inspect → damaged? → request
info → inspect again" is not a loop — the tree is `Inspect item → (damaged) →
replace`, and the back-and-forth is acquiring the data needed to evaluate
"damaged". The discriminating test:

> Does re-executing change the state of the **case**, or only the state of your
> **knowledge** about the case?

State-changing → tree. Knowledge-acquiring → DAG.

This task writes **no implementation code**. Per the brief's Phase 0 discipline,
the target is hand-built before extraction code exists, so that the model can be
falsified for the cost of a day rather than a month. If the returned-order case
cannot be expressed in this model, the model is wrong and Phase B is never
written.

Not a `tdd` task: hand-authoring a fixture and a decision record has no failing
test to derive. It returns to the human for judgement.

## Acceptance Criteria

- [x] `docs/process-model.md` records the model, and every decision names the
      alternative it rejected (the `docs/data-model.md` convention).
- [x] `backend/tests/fixtures/returned_order/gold_tree.json` expresses the
      returned-order case in the new model, hand-authored from the three
      existing source `.txt` files, in `dump_graph` format.
- [x] Every tree node has exactly **one** parent — the invariant Reingold–Tilford
      depends on.
- [x] Every non-`evidenced_by` edge carries evidence, and every evidence id
      resolves to one of the three real source documents.
- [x] Every predicate leaf references a `DataElement` id that exists in the graph.
- [x] At least one `DataElement` has **multiple** `derived_from` parents — if
      nothing in a real process needs a DAG, the second layer is not earned.
- [x] The reconvergence rule is exercised: at least one activity occupies two
      tree positions sharing one `Activity` identity.
- [x] A written report says what did **not** fit, specifically: whether any
      state-changing loop survives the knowledge/state test, and whether the
      predicates were read out of the transcripts or invented.

## Notes

Findings are recorded in `docs/process-model.md` §"What the hand-build found".
