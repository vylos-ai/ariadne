---
status: done
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# `Process` node type + `part_of` edge

## Description

Ariadne's goal is a complete map of **all** of a company's business processes,
mapped from unstructured documents. The schema cannot express that today. There
is no `Process` node type and no way to say which process a step belongs to —
`Node` has exactly four fields (`id`, `type`, `properties`, `evidence_ids`) and
nothing anywhere reads a grouping key. The only namespacing that exists is
`pipeline.py::_namespace_id`, a per-*source-document* SHA prefix that entity
resolution deliberately erases; it is collision avoidance, not a partition.

So today a graph is a flat pool of nodes, and the de-facto unit of separation is
the file: one store per process, one `serve` per store. That is exactly the wrong
boundary, because the interesting questions are cross-process — which systems
does Finance touch in five processes, which role owns steps everywhere, which
policy governs three of them. File-level separation destroys precisely the
structure a graph is supposed to expose.

This task adds the representation only. Extraction (0030) and UI (0031) follow.

The decision (2026-07-29): a process is a **first-class node**, not a string
property. A `process_id` in `properties` would be cheaper, but a process would
then be unable to carry evidence or relate to other processes — and provenance
on every non-trivial fact is the trust boundary CLAUDE.md is built on. Grouping
23 nodes under a heading is a non-trivial claim about the business and needs to
be evidenced like any other.

Membership is a **new `part_of` edge type**. Overloading `depends_on` was
rejected: it already means "this step needs that step", and reusing it would make
`query.py` traversal and `to_mermaid` ambiguous.

Only `ProcessStep`, `Decision` and `Exception` take `part_of`. `Role`, `System`,
`DataObject` and `Policy` deliberately stay shared and unscoped — a shared ERP
system spanning six processes is a fact worth seeing, not a modelling error, and
forcing them into exactly one process would destroy the cross-process structure
that is the whole point. `Evidence` is never `part_of` anything.

## Acceptance Criteria

- [ ] `NodeType.PROCESS = "Process"` and `EdgeType.PART_OF = "part_of"` in
      `src/ariadne/schema.py`. `NODE_TYPES`/`EDGE_TYPES` pick both up
      automatically; `test_schema.py::test_node_types_cover_all_eight` asserts
      strict set equality and must be updated (including its name).
- [ ] `part_of` carries evidence like any other non-provenance edge — it is
      **not** added to `_EVIDENCE_EXEMPT_EDGE_TYPES`.
- [ ] `validation.py` gains a check that `part_of` edges point *from* a
      `ProcessStep`/`Decision`/`Exception` *to* a `Process`, and that no other
      node type is the source. Report it like existing validation failures.
- [ ] A node may belong to more than one process — do **not** enforce exactly
      one `part_of` per step. Genuinely shared steps exist and forcing a choice
      loses information. `validate` may report multi-process steps as
      informational, not as an error.
- [ ] `vault.py::render_index` gets a `Process` section like any other type
      (enum order is automatic). Node pages for a `Process` list their member
      steps via the existing `_related_links` edge grouping.
- [ ] `labels.py::_LABEL_KEYS` resolves a `Process` label — use `name`, so no
      change should be needed. Verify rather than assume.
- [ ] `graph.js::shapeFor` gains a `Process` case and `style.css` gains
      `--rg-Process-bg`/`--rg-Process-border` for light **and** dark, a node-fill
      rule and a legend swatch rule. Without these a `Process` node silently
      renders as an unstyled default rectangle. The legend entry itself is
      already data-driven and needs no change.
- [ ] `export.py::to_mermaid` is unchanged and continues to omit `Process` —
      a process-flow diagram is *of* one process, so a container node in the
      flow is meaningless. Confirm no `Process` node leaks into its output.
- [ ] Gold fixture regenerated: `tests/fixtures/returned_order/gold_graph.json`
      gains one `Process` node ("handling a returned order", evidenced from the
      existing three source docs) and `part_of` edges from its steps, decision
      and exceptions. Then regenerate `vault/*.md`, `vault/index.md`,
      `baseline_metrics.json` and `phase2_baseline_metrics.json` — all four are
      byte- or float-exact fixtures and will fail otherwise.
- [ ] `test_gold_standard.py::test_gold_graph_exercises_expected_node_types`
      updated to require `Process` (it uses `issubset`, so it passes silently
      without this — update it deliberately).
- [ ] CLAUDE.md's node/edge type lists updated to document both additions.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Most of the pipeline is already type-agnostic and needs **no** change:
`graph_store.py`/`sqlite_store.py` (`by_type` dispatches on the enum, SQLite
stores types as bare strings), `query.py` (branches only on edge type),
`mcp_server.py`, `web.py::get_graph` (counts are computed dynamically from
present nodes), and `app.js::renderSidebar` (groups dynamically, sorted).

The `for t in NodeType: store.by_type(t)` idiom is duplicated in five modules
(`validation.py:32`, `vault.py:153`, `eval.py:35`, `resolution.py:108`,
`baseline.py:85`). All are enum-driven and pick the new type up for free. Do not
refactor them here — that is a separate cleanup, and mixing it in makes this
diff much harder to review.

Watch `eval.py::_match_nodes`: node type is a **hard blocking key**, so a
type mismatch is an unrecoverable miss counting as both a false positive and a
false negative, and it cascades into edge recall via `_match_edges`. Expect the
baseline metrics to move when the gold graph gains nodes; regenerate them rather
than tuning anything to keep the old numbers.

`app.js::renderFallbackDiagram` hardcodes
`new Set(["ProcessStep", "Decision", "Exception"])`, a duplicated copy of
`export.py::_PROCESS_NODE_TYPES` in JS. Leave it — it is correct as-is for a
process flow. Noted only so it is not mistaken for an oversight.

Deliberately out of scope: extraction emitting `Process` nodes (task 0030), any
UI filtering or landscape view (task 0031), and process-to-process edges. A
`triggers` edge between two `Process` nodes is already legal under this schema
and needs no new type when 0030 wants it.
