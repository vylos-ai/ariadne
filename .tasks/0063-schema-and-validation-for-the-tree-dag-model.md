---
status: done
priority: high
owner:
created: 2026-08-17
updated: 2026-08-17
---

# Phase B: move the domain core to the tree/DAG model

## Description

`docs/process-model.md` is the specification for this task. Read it first — it
records the model, and every decision in it names the alternative it rejected.
Task 0062 hand-built `backend/tests/fixtures/returned_order/gold_tree.json`
(35 nodes, 60 edges) as the target; it is what "correct" means here.

The old model is **deleted, not preserved**. The graph becomes two layers:

- **Tree** — `Process`, `Step`, `Decision`. Strict tree: exactly one parent, no
  cycles. Reingold–Tilford depends on this invariant, so it is enforced, not
  hoped for.
- **DAG** — `DataElement`, `Activity`, `Role`, `System`. Multi-parent is the
  point.
- **Provenance** — `Evidence`, unchanged and still first-class.

Node types 9 → 8, edge types 10 → 9. `part_of` is gone entirely because tree
ancestry replaces it structurally; it was 10 of the old fixture's 38 edges.

This is a large mechanical change once `schema.py` lands. It is one task rather
than several because the repo-root suite must be green at the end of a task, and
there is no intermediate point where both models coexist coherently.

## Acceptance Criteria

### Schema

- [x] `NodeType` is exactly: `Process`, `Step`, `Decision`, `DataElement`,
      `Activity`, `Role`, `System`, `Evidence`.
- [x] `EdgeType` is exactly: `then`, `instance_of`, `reads`, `writes`,
      `performed_by`, `uses`, `derived_from`, `sourced_from`, `evidenced_by`.
- [x] `Edge` gains a `properties: dict` field. It is required by the model —
      `then` carries `outcome` and `exceptional` — and today's `Edge` has no
      place to put them. `edge_to_dict`/`edge_from_dict` round-trip it losslessly.
- [x] `Edge.__post_init__` still rejects a non-`evidenced_by` edge with empty
      `evidence_ids`. Provenance stays first-class.
- [x] `node_to_dict`/`node_from_dict`/`edge_to_dict`/`edge_from_dict` round-trip
      `gold_tree.json` byte-identically through `load_graph` → `dump_graph`.

### Validation

`validate(graph) -> list[Violation]` **reports, never raises** — partial graphs
are normal (task 0038). Each of these is a distinct violation kind:

- [x] A tree node (`Step`/`Decision`) with zero or more than one incoming `then`
      edge. A `Process` with any incoming `then` edge.
- [x] A `then` edge whose source or target is not a tree type.
- [x] A cycle in `then`.
- [x] A `derived_from` edge whose source or target is not a `DataElement`.
- [x] A cycle in `derived_from`.
- [x] A `sourced_from` edge whose target is not a `Role` or `System`.
- [x] A `Decision` with no predicate, or a predicate leaf naming an id that does
      not exist or is not a `DataElement`.
- [x] The existing checks survive: dangling/non-`Evidence` evidence refs, and
      `missing_label` for a non-`Evidence` node without a name.
- [x] **`validate(gold_tree.json)` returns zero violations.** If the hand-built
      gold standard violates the invariants, the invariants are wrong — report
      that rather than editing the fixture to fit.

### Consumers re-pointed

- [x] `query.py`: `_DOWNSTREAM_EDGE_TYPES` becomes `{then, writes}`.
- [x] `vault.py`: the index's "Needs attention" section no longer keys off the
      deleted `Exception` type. Node rendering is type-generic and should stay so.
- [x] `extraction.py`: imports and runs against the new types; `_DEFAULT_PAYLOAD`
      is a valid graph under the new model. **The prompt contract is NOT rewritten
      here** — that is Phase D, and predicates are the hard part of it.
- [x] `backend/tests/api/routes/test_graph.py` passes against the new model.

### Deletions (state each in the task notes, do not do them silently)

- [x] `export.py`, its tests, the CLI `mermaid` command and the `/mermaid` route
      are **deleted**. The mermaid renderer is keyed to node types that no longer
      exist; Phase F writes a tree-shaped one. A renderer for a dead model is dead
      code (repo convention).
- [x] `gold_graph.json`, `backend/tests/fixtures/returned_order/vault/`,
      `baseline_metrics.json` and `phase2_baseline_metrics.json` are **deleted**.
      They encode the old model.
- [x] `baseline.py` and `test_baseline.py` go with them. **This removes a real
      regression gate** — the Phase 2 baseline (node F1 0.649 unresolved → 0.941
      resolved) is the strongest test in the repo. It returns at Phase D against
      `gold_tree.json`. Record this loss explicitly in the notes; it is a
      deliberate consequence of changing the model, not a test weakened to get
      green.

### Green gate

- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .`
- [x] The Neo4j conformance suite passes against a live server (`docker compose
      up -d --wait neo4j`, then `set -a; source .env; set +a`). New node types are
      new labels and need no migration — confirm that is actually true rather than
      assuming it.

## Notes

### Deletions made, and what each one cost

Stated here rather than done quietly, per the acceptance criteria.

- **`export.py`, `test_export.py`, the CLI `export` subcommand and the
  `GET /mermaid` route.** The mermaid renderer keyed off `ProcessStep`,
  `Exception`, `DataObject`, `owned_by`, `requires`, `produces` and `triggers`
  -- six of the seven no longer exist. The whole `export` subcommand went, not
  just `--format mermaid`: mermaid was the only exporter, so what remained was
  a dispatch table with nothing in it. Phase F writes a tree-shaped renderer.
- **`gold_graph.json`, `vault/`, `baseline_metrics.json`,
  `phase2_baseline_metrics.json`.** All four encode the old model.
  Deleting `vault/` also removed
  `test_committed_reference_vault_matches_current_render`, which pinned the
  vault renderer's output byte-for-byte against a committed reference. Vault
  determinism is still covered (`test_render_vault_is_deterministic_across_runs`
  renders twice and compares), but the *committed* reference is gone until a
  tree-shaped vault is regenerated.
- **`baseline.py` and `test_baseline.py`.** **This removes the repo's strongest
  regression gate.** The Phase 2 baseline (node F1 0.649 unresolved -> 0.941
  resolved, edge F1, grounding) is the only test that measured extraction and
  resolution *quality* rather than shape, and nothing replaces it right now.
  It returns at Phase D scored against `gold_tree.json`. This is a deliberate
  consequence of changing the model -- the numbers were measured against a
  gold standard that no longer exists and could not be carried over -- and not
  a test weakened to reach green.

### Confirmed rather than assumed

New node types really do need no Neo4j migration: `_ensure_schema` created
`ariadne_seq_step`, `ariadne_seq_dataelement` and `ariadne_seq_activity` on
connect and the full conformance suite passed against the running server with
`ARIADNE_REQUIRE_NEO4J=1`. One residue worth knowing about: a server that
predates this task keeps its now-orphaned indexes for `ProcessStep`,
`DataObject`, `Exception` and `Policy`. They index labels no node will carry
again, so they are inert, and they are deliberately *not* dropped -- a store
that deletes indexes it did not create is worse than a little drift.

### Out of scope

Out of scope, deliberately: the extraction prompt contract (Phase D), scoping
resolution to the DAG layer (Phase E), and every projection and the frontend
(Phase F). `backend/app/api/routes/graph.py` and `frontend/` are expected to
break and stay broken until Phase F — regenerate the OpenAPI client then, not
now.

Open in the model and **not** to be resolved here: n-way branch representation
(`docs/process-model.md` §8). Two-outcome branches are a boolean `eq`; do not
invent a general mechanism for three.
