---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Replace the SQLite store with a Neo4j backend

## Description

Direction set 2026-08-05: **Neo4j becomes the durable graph store, replacing
SQLite.** `InMemoryGraphStore` and the `.json` format survive as test substrate
and gold-standard format; `SqliteGraphStore` and its migration machinery are
deleted.

This is a smaller change than it sounds, because the seam already exists. The
`GraphStore` protocol in `graph_store.py` is a handful of methods and nothing
downstream talks to a database. `extraction.py`, `resolution.py`, `vault.py`,
`export.py`, `eval.py` and `mcp_server.py` are store-agnostic; `query.py` uses
only `neighbors` and `get_node`; `cli.py` and `pipeline.py` only call
`open_store(path)`. `tests/ariadne/test_graph_store.py` is already a
parametrised conformance suite, so the test plan is largely "swap a fixture
param and make it pass".

**Why SQLite goes.** Its rationale was explicit and good: one file, no server,
a deployment an SMB can actually run (CLAUDE.md, task 0035). Task 0042 moves the
project onto the Vylos FastAPI template, whose deployment is Docker Compose with
Postgres and Traefik. Once a compose stack is the baseline, "avoids running a
server" no longer describes anything, and adding a `neo4j` service is one more
block. Keeping SQLite would buy a serverless path nobody takes, at the cost of
double-maintaining every schema change. Recording this so the reversal of task
0035's decision is on the record rather than drift — an earlier pass through
this decision chose to keep SQLite alongside, under the pre-template premise.

**The remaining honest tension.** CLAUDE.md's "Graph store choice" entry rejects
Neo4j partly because all multi-hop traversal already lives in ~197 lines of
Python BFS in `query.py`, so Cypher replaces something that works. That is still
true. The counter-argument, which is why this is happening: as the graph grows
and queries get shapelier — all paths from any `Role` to an `Exception`,
filtered by process, as-of a date — hand-rolled BFS stops being cheap, and the
temporal/reification model in the brief stays tidy in Cypher and gets ugly in
Python.

**Do not port traversal to Cypher in this task.** `query.py` stays as it is.
This task delivers a backend that passes the existing conformance suite. Whether
traversal moves into Cypher is a separate architectural change needing its own
task and its own justification — the same boundary task 0035 drew when it
declined to move traversal into SQL.

### Design decisions to make deliberately

- **Node types map to Neo4j labels, edge types to relationship types.** Storing
  everything as `:Node {type: "ProcessStep"}` with `:REL {type: "part_of"}`
  would work and would waste the entire reason for using Neo4j — Browser and
  Bloom colour by label, and Cypher patterns key off relationship type. Use
  `NodeType`/`EdgeType` values directly, plus a shared `:AriadneNode` label so a
  uniqueness constraint on `id` can be declared once. Check `labels.py` before
  inventing a second naming scheme.
- **`open_store()` dispatches on path suffix**, which does not describe a
  server. Add a scheme branch (`bolt://`, `neo4j://`, `neo4j+s://`) ahead of the
  suffix check, and keep the `ValueError` message listing everything supported.
  Credentials come from the environment (template's `core/config.py` settings
  pattern), never from the URI string.
- **Property encoding.** Neo4j property values cannot be nested maps, so
  `Node.properties` must be JSON-encoded into a single property rather than
  flattened into top-level properties — flattening breaks round-tripping and
  collides with `id`/`type`. `evidence_ids` is a list of strings and can be
  stored natively; decide, and document, which way it goes so
  `node_to_dict`/`node_from_dict` stay the only route between domain model and
  storage.
- **Testing against a real server.** These tests need a live Neo4j. A
  skip-if-unavailable marker is acceptable locally, but **CI must actually run
  them** — a backend whose conformance tests silently skip is not a tested
  backend. Add a `neo4j` service to `compose.yml` and to the CI workflow.

## Acceptance Criteria

- [x] `neo4j` (official Python driver) added to the backend dependencies.
- [x] `neo4j_store.py` implements the full `GraphStore` protocol.
- [x] **The `GraphStore` protocol is unchanged and no consumer needs edits.**
      `cli.py`, `query.py`, `pipeline.py`, `vault.py`, `export.py`, `eval.py`,
      `mcp_server.py` and the graph API router must be untouched. If one needs
      changing, the abstraction has leaked and that is the bug to fix.
      *Protocol unchanged. `query.py`, `vault.py`, `export.py`, `eval.py`,
      `mcp_server.py` and `api/routes/graph.py`: untouched. `cli.py`: SQLite
      references only (the `upgrade` command, help strings). `pipeline.py`:
      one real change, see "Consumer change" below.*
- [x] The conformance suite's `store` fixture params become
      `["memory", "neo4j"]` and the **existing tests pass unchanged**. Do not
      rewrite a test to fit the backend; a test that needs changing is a
      behaviour difference and needs justifying in this file.
      *All 19 conformance tests pass verbatim against Neo4j. None rewritten.*
- [x] The dangling-endpoint guard in `add_edge` raises the same errors, verbatim,
      as `InMemoryGraphStore`.
- [x] Node types are Neo4j labels and edge types are relationship types; a
      uniqueness constraint on node `id` and an index supporting `by_type` are
      created on connect.
- [x] `open_store()` accepts a `bolt://`/`neo4j://` URI and returns a
      `Neo4jGraphStore`; the unsupported-input `ValueError` names URI schemes
      alongside `.json`, and no longer offers `.db`/`.sqlite`.
- [x] Credentials read from environment/settings, documented in the README. No
      credentials in code, tests, or committed config.
- [x] Round-trip test: a graph written via Neo4j and read back is identical to
      the same graph through `InMemoryGraphStore` — including `properties` and
      `evidence_ids`.
- [x] **Deletions:** `sqlite_store.py`, `tables.py`, `migrations.py`, Ariadne's
      `alembic/` tree, the root `alembic.ini`, `test_migrations.py`, the
      `upgrade` CLI command and its tests, and the `sqlalchemy`/`alembic`
      dependencies *if* nothing else uses them. Note that the template's own
      Alembic tree (Postgres, for user models) is a different tree and stays.
      *All deleted. `sqlalchemy` dropped; `alembic` **kept** — it is the
      template's Postgres tree (`backend/app/alembic/`, `backend/alembic.ini`),
      which is a different tree and stays.*
- [x] The Phase 0 gold-standard eval produces the same scores against a
      Neo4j-backed graph as it did against SQLite.
      *node f1 `0.641025641025641`, edge f1 `0.2894736842105263`, grounding
      `0.9882352941176471`, violations `0` — identical in-memory and via Neo4j.*
- [x] `neo4j` service added to `compose.yml` and to CI; the conformance tests
      run in CI rather than skipping.
- [x] CLAUDE.md's "Graph store choice" entry rewritten to record Neo4j as the
      decision and why SQLite was retired, so brief and code do not disagree.
- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .` pass

## Outcome

**324 → 323 tests, every delta accounted for:**

| Change | Δ |
| --- | --- |
| `test_migrations.py` deleted (7 tests, unparametrised) | −7 |
| `test_sqlite_store_persists_after_close_and_reopen` removed (re-expressed as `test_the_store_persists_across_connections` in `test_neo4j_store.py`) | −1 |
| `test_open_store_db_suffix_opens_sqlite_store` (2 params) removed | −2 |
| `test_round_trip_through_neo4j_matches_the_in_memory_store` added (conformance-parametrised, ×2) | +2 |
| `test_open_store_bolt_uri_opens_neo4j_store` added | +1 |
| `test_open_store_dispatches_on_uri_scheme_not_path_suffix` added (×6 schemes) | +6 |
| `test_open_store_error_names_every_supported_location` added | +1 |
| `test_neo4j_store.py` added (10 tests) | +10 |
| `tests/api/routes/test_graph.py` reparametrised 3 backends → 2 (12 tests each) | −12 |
| `test_graph_store_setting_defaults_to_a_local_bolt_uri` added | +1 |
| conformance fixture `sqlite` → `neo4j`; `test_cli.py` / `test_pipeline.py` SQLite tests rewritten as Neo4j tests | 0 |

### Design decisions, as made

- **Labels/relationship types.** `NodeType` values are labels, `EdgeType`
  values are relationship types, plus a shared `:AriadneNode`. Verified through
  raw Cypher in `test_neo4j_store.py`, not just through the store, so a
  regression to a generic `:Node` blob fails a test rather than passing
  conformance quietly. `labels.py` is fuzzy *label-matching* for entity
  resolution — unrelated, no naming collision.
- **Property encoding.** `Node.properties` → one JSON string (Neo4j values may
  not be nested maps; flattening collides with `id`/`seq`). `evidence_ids` →
  **native Neo4j list**, so provenance stays queryable from Cypher/Browser
  instead of hiding in a blob. `node_to_dict`/`node_from_dict` remain the only
  route between model and storage.
- **Insertion order.** The `GraphStore` contract is order-preserving
  (`InMemoryGraphStore` returns insertion-ordered lists and the conformance
  suite compares whole lists), and Neo4j guarantees no scan order. Every node
  and relationship carries a monotonic `seq`; every read is `ORDER BY seq`. The
  counter is per-store, seeded from the database on connect — order is only
  defined relative to one writer anyway.
- **Type-changing upserts.** `NodeType` is a closed set of nine, so an upsert
  statically `REMOVE`s the other eight labels before setting the new one. No
  node is left carrying two schema labels, and no dynamic-label Cypher is
  needed.
- **Credentials** come from `NEO4J_USER`/`NEO4J_PASSWORD` via
  `neo4j_store.env_auth()` — plain environment variables, *not*
  `app.core.config.Settings`. Importing `Settings` into `app/ariadne/` would
  couple the store-agnostic, web-agnostic domain core to the FastAPI app and
  make the CLI refuse to open a graph without a Postgres DSN. This matches how
  `llm.py` already reads `ARIADNE_LLM_*`. Under Compose the `.env` values
  arrive as real environment variables, so both consumers see the same thing.
- **CI must not skip.** `ARIADNE_REQUIRE_NEO4J=1` turns the local
  skip-if-unavailable into a hard `pytest.fail`; the workflow sets it and
  starts the service with `docker compose up -d --wait`. Availability is probed
  **once per session** with a 5s timeout — the driver's 30s default would turn
  "no server" from a fast skip into a multi-minute hang.

### `GRAPH_STORE` default changed to `bolt://localhost:7687`

`compose.yml` passes `GRAPH_STORE=${GRAPH_STORE-bolt://neo4j:7687}`, so the
containerised app only gets the service-name URI when the variable is *unset*.
`.env.example` previously pinned `GRAPH_STORE=graph.json`, which would have won
and pointed every Compose stack at a file that isn't there. So the value now
lives in exactly one place — the `Settings` default, covering a backend run
outside Compose — and `.env.example` documents it commented out.

### Consumer change: `pipeline.py`

One consumer needed a real edit, and it is worth recording rather than
glossing. `run_extraction_pipeline` did `graph_path = Path(graph_path)` and
`graph_path.parent.mkdir(...)`. `Path("bolt://host:7687")` silently collapses
to `bolt:/host:7687`, so `--graph bolt://…` addressed nothing and created a
stray `bolt:` directory. The fix keeps the location uncoerced and moves the
`mkdir` into `_commit`, which already branches on `isinstance(store,
InMemoryGraphStore)` — i.e. into the one place that knows the location is a
file at all. **No scheme knowledge was added to `pipeline.py`**, and the
`GraphStore` protocol did not change: this was a filesystem assumption in a
consumer, not a leak in the abstraction.

## Notes

**Sequencing: 0041 → 0042 → this.** Task 0041 (seam cleanup) lands first so this
backend is written against a clean protocol without file-shaped `save`/`load`.
Task 0042 (repo restructure) lands second so this code is written once, in its
final home under `backend/app/ariadne/`, under the template's tooling — rather
than written in `src/ariadne/` and immediately moved.

Out of scope: moving traversal to Cypher, Neo4j clustering/HA, async driver
usage, multi-tenancy, and any graph-visualization work (task 0043).

**Licensing note for the project, not for this task:** Neo4j Community Edition
is GPLv3, Enterprise is commercial. Talking to a separate server over Bolt is
the normal arrangement and is not generally treated as derivative work, but
*bundling* Neo4j into a self-hosted distribution needs a real answer. Belongs in
CLAUDE.md's licensing/positioning open question.
