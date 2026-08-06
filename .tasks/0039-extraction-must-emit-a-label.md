---
status: done
priority: high
owner:
created: 2026-07-29
updated: 2026-08-06
---

# Extraction must emit a label for every node

## Description

The first live extraction run (2026-07-29, three Phase 0 fixture documents,
`anthropic:claude-opus-4-8`) produced 22 `ProcessStep` nodes, and **not one of
them had a `name`**. The model emitted `description`, `performer`, `note`,
`channel`, `reason` and `example` instead — reasonable-looking properties, none
of them a label.

`labels.py::_LABEL_KEYS` checks `name`, `label`, `summary`, `source`, so every
one of those nodes resolved to the empty string. Downstream, that means:

- **Entity resolution collapsed all 22 into one node** — see task 0038, which
  fixes the merging half of this.
- The vault renders them without a usable heading.
- The raw graph view and the sidebar have nothing to draw on them.
- `find_nodes` cannot match them, so an agent — the primary consumer — cannot
  retrieve them at all.

Nothing in the pipeline requires a label. `ExtractedNode` does not have a `name`
field, and `_INSTRUCTIONS` never asks for one; the schema hint that reaches the
model is `Field(description=f"Hint, one of: {sorted(NODE_TYPES)}")` for the
*type* only. `properties` is a schema-free dict by design (CLAUDE.md), so a
model that fills it with plausible keys is not doing anything wrong — the
contract simply was never stated.

**This is not the fix for the merge bug.** Task 0038 is. Making a label more
likely reduces how often the problem appears without changing what happens when
a node still arrives unlabelled — and it will, because the properties dict is
deliberately open. Both tasks are needed, and 0038 is the one that prevents data
loss.

## Acceptance Criteria

- [x] `_INSTRUCTIONS` states the contract explicitly: every node carries a short
      human-readable `name` (for `Evidence`, a `summary`), distinct from any
      longer `description`. Say what a good name looks like — a short noun
      phrase naming the thing ("Inspect returned item"), not a sentence.
- [x] `ExtractedNode` gains a `name` field so the contract is in the output
      schema the model is handed, not only in prose instructions. Pydantic AI
      validates against it, which is a far stronger guarantee than a request
      buried in the system prompt.
- [x] Decide deliberately whether `name` is required or optional in
      `ExtractedNode`, and write down why. A hard requirement gets compliance
      but invites the model to invent a name for something it should not have
      extracted at all; optional-with-instruction is weaker but honest. Prefer
      required — a node nothing can name is not usable by an agent — but the
      reasoning belongs in the code.
- [x] `properties` stays schema-free otherwise. Do not take this as licence to
      pin down the whole dict; the open shape is a deliberate CLAUDE.md decision
      and only the label is being contracted here.
- [x] A node that still arrives without a label is handled explicitly rather
      than by accident — do not silently drop it, and do not synthesise a label
      from the id or from `description`. A synthesised label is a fact about the
      business that no evidence supports.
- [x] `_DEFAULT_PAYLOAD` and `FakeExtractionProvider` keep the suite offline and
      are updated to match the new shape.
- [x] **A test with label-less input.** The existing fixtures all have `name`,
      which is exactly why this went unnoticed — add coverage where a provider
      returns nodes without one, and assert the pipeline's chosen behaviour.
- [x] Re-run the live extraction over the three fixture documents and confirm
      every non-`Evidence` node has a resolvable label. The unit tests prove the
      contract exists; only a live run proves the model honours it.
- [x] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

**2026-08-06 — done** (`VERDICT: APPROVE`). `ExtractedNode.name` is required, `_INSTRUCTIONS`
states the contract, `_fold_name_into_properties` folds it into
`properties["name"]` (an explicit `properties["name"]` wins), and an unlabelled
node is kept unlabelled — never dropped, never synthesised — surfacing via task
0038's `missing_label` violation. Baselines did not move: the baseline provider
derives payloads from `gold_graph.json`, where labels already live in
`properties["name"]`, so the fold is a no-op on that path.

**Live run, 2026-08-06** — the contract held on the first attempt. All 56
extracted nodes carried a resolvable label; zero unlabelled. The names came back
as the short noun phrases `_INSTRUCTIONS` asks for ("Inspect returned item",
"Send prepaid shipping label", "Create replacement order in Order Mgmt System"),
not sentences, and no `UnexpectedModelBehavior` was raised — the required-`name`
schema caused no validation failures, so there is nothing to record under the
"if it fails often, that is its own task" clause.

Compare 2026-07-29, when 22 of 22 ProcessSteps came back unnamed. See task 0038
for the resolution-side numbers from the same run.

Baseline metrics may move — `eval.py::_match_nodes` matches on labels via
`_labels_match`, so changing what extraction emits changes matching. Regenerate
the fixtures rather than tuning to preserve the numbers, and report what moved.

Coordinate with task 0038: if 0038 lands first (it should — it is the one that
prevents data loss), its new `validate` check for unlabelled nodes gives this
task a ready-made assertion to test against.

Out of scope: enforcing any other property key, per-type property schemas, and
retrying or repairing a bad extraction response. If a required-`name` schema
turns out to cause frequent validation failures against a real model, that is
worth knowing and worth its own task — record the observation rather than
quietly widening the schema to make the failures stop.
