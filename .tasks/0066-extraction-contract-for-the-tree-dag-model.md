---
status: backlog
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase D: extraction against the tree/DAG contract

## Description

Rewrite the extraction contract for the new model, and bring back the quality
regression gate that task 0063 deleted.

This is the hardest task in the sequence, and the reason is stated up front in
`docs/process-model.md` §4: **structured predicates are the hardest thing to ask
an LLM to produce from a messy transcript**, and they are load-bearing — they are
the only link between the tree and DAG layers, and everything Phase C computes
rests on them.

The mitigation is task 0039's lesson, and it is not optional here: the predicate
goes in the **Pydantic output schema**, so Pydantic AI validates it. A request
buried in a system prompt is a far weaker guarantee than a type the model must
satisfy.

Two rules carried forward from the tasks that earned them:

- **Never synthesise.** A predicate that cannot be produced is surfaced as a
  violation, not invented. A fabricated predicate is a claim about the business
  that no evidence supports (task 0039). The same rule that keeps unlabelled
  nodes unlabelled applies here.
- **Never tune to preserve a number.** If baselines move, regenerate them and
  report what moved and why (task 0038).

## Acceptance Criteria

- [ ] `ExtractedNode`/`ExtractedEdge`/`ExtractionPayload` in
      `backend/app/ariadne/extraction.py` express the new model. `Edge` carries
      `properties`, so `then` edges can carry `outcome`/`exceptional`.
- [ ] A `Decision`'s predicate is a **typed structure in the output schema**, not
      a free-text field and not a post-hoc parse.
- [ ] `_INSTRUCTIONS` teaches the knowledge/state test (`docs/process-model.md`
      §2) explicitly — it is the rule that decides whether something is a `Step`
      or a `DataElement`, and it is not guessable from the type names. State that
      most apparent loops are predicate evaluation, not iteration.
- [ ] Extraction never emits a second `then` parent for a node. Where the source
      is ambiguous about ordering, one parent is nominated and the ambiguity is
      surfaced — not silently resolved and not left as two edges.
- [ ] `eval.py` scores the two layers **separately**. The existing
      `(type, fuzzy-label)` node matching survives; a model with two layers needs
      two numbers, because tree structure and DAG completeness fail in different
      ways and a single F1 hides which.
- [ ] `baseline.py` and its offline regression test return, scored against
      `gold_tree.json`, with freshly recorded metrics. **This is the gate task
      0063 deleted and it must come back** — it is the only test that measures
      quality rather than shape.
- [ ] A live extraction run over the three `returned_order` source documents,
      with before/after eval numbers in the report and an explanation of every
      movement. Report honestly how often a usable predicate came out.
- [ ] `uv run pytest && uv run ruff check . && uv run ruff format --check .`

## Notes

Depends on 0063 (schema) and benefits from 0065 (readiness gives a second,
structural way to tell whether extracted predicates are any good).

If required predicates cause frequent validation failures against a real model,
**record the observation rather than quietly widening the schema to make the
failures stop** — task 0039's out-of-scope note, and it applies with more force
here because the predicate is harder than a name.

Out of scope: entity resolution (Phase E, task 0067).
