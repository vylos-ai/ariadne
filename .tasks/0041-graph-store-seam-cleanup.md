---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Lift save/load off the GraphStore protocol; add all_nodes/all_edges

## Description

`GraphStore` (`graph_store.py:34-51`) carries `save(path)` and `load(path)`.
They are inherited from the era when the JSON file *was* the store, and they
are a serialization concern wearing a storage interface's clothes:

- In `SqliteGraphStore` they are already vestigial — JSON export/import kept
  only so fixtures and the eval harness stay backend-agnostic (task 0035's
  criteria say so explicitly), not because they are how SQLite persists.
- For any server-backed store (Neo4j, task 0040) they are meaningless. The
  choices are a silent no-op, a raise, or an export — and a protocol method
  whose contract is "depends on the backend" is not a contract.

Meanwhile the protocol is missing the operation four modules actually want.
"Give me every node" is spelled `[node for type_ in NodeType for node in
store.by_type(type_)]` in **four** places — `eval.py:36`, `resolution.py:109`,
`validation.py:45`, `baseline.py:97` — with the edge equivalent duplicated
alongside it. That is a protocol gap being papered over by copy-paste, and on a
server-backed store it is also the slow way to do it (one query per type
instead of one query).

So: swap two file-shaped methods out for two graph-shaped ones.

### Shape of the change

- Add `all_nodes()` and `all_edges()` to the `GraphStore` protocol. Each backend
  implements them directly (in-memory: return the collections; SQLite: one
  `SELECT` each; Neo4j: one Cypher each) rather than looping the type enums.
- Remove `save`/`load` from the protocol. Replace with module-level
  `dump_graph(store, path)` / `load_graph(store, path)` in `graph_store.py`,
  built on `all_nodes`/`all_edges` and `add_node`/`add_edge`. They then work for
  every backend, present and future, with one implementation — and the JSON
  format stays exactly what it is today, so `data/` fixtures and the gold
  standard are unaffected.
- Replace the four duplicated comprehensions with `all_nodes()`/`all_edges()`
  calls and delete the private helpers that wrapped them.

## Acceptance Criteria

- [x] `all_nodes()` and `all_edges()` are on the `GraphStore` protocol and
      implemented natively by every backend — no implementation loops over
      `NodeType`/`EdgeType` calling `by_type`.
- [x] `save`/`load` are gone from the protocol and from every backend class.
      Module-level `dump_graph(store, path)` / `load_graph(store, path)` replace
      them, with one backend-agnostic implementation.
- [x] **The on-disk JSON format is byte-for-byte unchanged.** Existing fixtures,
      the Phase 0 gold standard, and any `graph.json` a user already has must
      load without modification — cover that with a test against a committed
      fixture, it is the case that actually protects users.
- [x] All six `save`/`load` call sites updated: `pipeline.py:123`,
      `graph_store.py:125`, `eval.py:155,157`, `baseline.py:66,286`,
      `cli.py:119`.
- [x] The four duplicated all-nodes/all-edges comprehensions in `eval.py`,
      `resolution.py`, `validation.py` and `baseline.py` are replaced by the new
      protocol methods, and their now-redundant private helpers deleted (no dead
      code — see CLAUDE.md conventions).
- [x] `node_to_dict`/`node_from_dict`/`edge_to_dict`/`edge_from_dict` remain the
      only route between domain model and serialized form.
- [x] `open_store()` keeps its current behaviour, including the `create=True`
      semantics for a missing `.json` and the loud failure on a typo'd suffix.
- [x] The conformance suite covers `all_nodes`/`all_edges` for every backend
      param, including the empty-store case and ordering expectations (state
      whether order is guaranteed — if it is not, tests must not depend on it).
- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .` pass

## Notes

**This is first in the chain: 0041 → 0042 (restructure) → 0040 (Neo4j) →
0043 (renderer).** The problem is fully knowable without Neo4j, it is testable
against the two backends that exist today, and it means the Neo4j backend is
written against a clean five-method seam instead of seven with a documented
stopgap. Task 0035 sequenced itself ahead of 0029 for the same reason.

Doing it before the restructure also keeps it a small, verifiable diff in the
layout its tests were written for — rather than a refactor tangled up with a
2,500-line file move.

This is a refactor with no user-visible behaviour change. If a test needs
rewriting to pass, that is a signal the refactor changed semantics — stop and
work out why rather than adjusting the test.

Out of scope: streaming/pagination for large graphs, and any change to the JSON
schema itself. `all_nodes()` returning a full list is fine at current scale;
revisit when a real graph makes it hurt.

## Implementation record (2026-08-05)

Landed. Reviewer verdict: **APPROVE** (no CRITICAL/WARNING/SUGGESTION findings). `uv run pytest` 359 passed; ruff check + format clean.

**One protocol method beyond the plan: `clear()`.** `load_graph` must replace a
store's contents, and both former `load` implementations did exactly that
(`InMemoryGraphStore` reassigned its dicts, `SqliteGraphStore` issued
`DELETE FROM edges/nodes`). Without `clear()` on the protocol there is no
backend-agnostic way to express it. Three methods added, two removed.

**Trap caught during the refactor.** `vault.py`'s local `_all_nodes` did not
just collect nodes -- it returned them `sorted(key=lambda n: n.id)`, because
vault output must be byte-stable to stay diffable (module docstring). A
mechanical rewrite to `store.all_nodes()` would have silently changed vault
file ordering. Preserved as `_sorted_nodes(store)`, which now wraps
`all_nodes()`. Six duplicated helpers were found, not four: `eval.py`,
`resolution.py`, `validation.py`, `vault.py`, plus `baseline.py::_merge_into`
looping both enums.

**Bonus cleanup:** `query.py` and `web.py` were importing `eval.py`'s *private*
`_all_nodes`/`_all_edges` across module boundaries. Both now call the protocol
directly and import only `_node_label` from `eval`.

Verification beyond the suite:
- Gold-standard eval after the change: node f1 0.641, edge f1 0.289,
  grounding 0.988, 0 violations -- matching the committed reference metrics
  asserted in `test_baseline.py`.
- `test_dump_graph_preserves_the_on_disk_json_format` asserts the committed
  `gold_graph.json` survives a load/dump cycle **byte-for-byte** (no trailing
  newline, as before).
- Domain core untouched: `extraction.py`, `schema.py`, `labels.py`,
  `export.py`, `mcp_server.py` do not appear in the diff at all.
