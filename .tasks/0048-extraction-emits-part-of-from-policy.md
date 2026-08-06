---
status: todo
priority: medium
owner:
created: 2026-08-06
updated: 2026-08-06
---

# Extraction emits `part_of` from `Policy` nodes

## Description

Found by the 2026-08-06 live run over the three Phase 0 fixture documents
(`anthropic:claude-opus-4-8`). `ariadne validate` reported two violations:

```
[part_of_bad_source] e43803f2a7fb-final-sale-if-worn-policy -> e43803f2a7fb-handle-customer-return
[part_of_bad_source] 698c1fd5864c-final-sale-policy -> 698c1fd5864c-returns-process
```

Both are a `Policy` node claiming to be `part_of` a `Process`. CLAUDE.md is
explicit that `Role`, `System`, `DataObject` and `Policy` are **never**
`part_of` anything — they are shared across processes, and that cross-process
reach is the structure the graph exists to expose. Scoping a policy to one
process hides exactly the thing worth seeing: that the same final-sale rule
governs several processes at once.

The validator caught it, which is the system working. But the fix belongs
upstream: extraction should not emit the edge in the first place. `part_of` is
described to the model alongside the other edge types with no statement of which
node types may be its source, so a model connecting a policy to the process it
governs is making a reasonable guess against an unstated contract — the same
shape of gap as task 0039, where `name` was expected but never asked for.

Note this is a mild case, not data loss: the edges are rejected by `validate`
rather than silently absorbed, and the underlying claim ("this policy governs
this process") is real and worth capturing. It just needs a different edge.

## Acceptance Criteria

- [ ] `_INSTRUCTIONS` states which node types may be the source of a `part_of`
      edge — `ProcessStep`, `Decision`, `Exception` only — and says why the
      others are excluded, so the model has the reasoning and not just the rule.
- [ ] Decide what a `Policy`-governs-`Process` claim should become instead, and
      write down the decision. Existing candidates from the schema are
      `depends_on` and `requires`; inventing a new edge type needs asking first
      per CLAUDE.md. Dropping the claim entirely is also a legitimate answer if
      no existing edge fits — but say so deliberately rather than by omission.
- [ ] A test that a `part_of` edge from a `Policy` (and from `Role`, `System`,
      `DataObject`) is handled per the decision above, using a provider payload
      that emits one.
- [ ] Re-run the live extraction over the three fixture documents and confirm
      `ariadne validate` reports zero `part_of_bad_source` violations.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Do not fix this by loosening the validator. The rule it enforces is a
deliberate CLAUDE.md decision about what the graph is for, and the violation
report is the correct behaviour — the extraction contract is what is missing.

Out of scope: any other extraction-contract tightening. If the live run surfaces
further edge-direction mistakes, file them separately rather than widening this
task into a general prompt overhaul.
