---
status: done
priority: medium
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Port the SQLite store to SQLAlchemy + add Alembic migrations

## Description

Direction set 2026-07-29: database work in this project uses **SQLAlchemy** and
**Alembic**. This task ports the existing store and establishes the migration
path.

For context on what already exists: SQLite *is* already the graph store. Tasks
0023/0024 built `src/ariadne/sqlite_store.py` on stdlib `sqlite3` and wired it
into the CLI via `graph_store.open_store(path)`, which picks the backend from
the path suffix (`.json` → `InMemoryGraphStore`, `.db`/`.sqlite` →
`SqliteGraphStore`). So this is a port, not a new capability, and the store
protocol boundary that makes the port safe is already in place.

**The honest tension, stated once.** `sqlite_store.py`'s docstring justifies
stdlib `sqlite3` explicitly: "durable, indexed storage rather than a query
engine -- all multi-hop traversal already lives in Python in `query.py`", and
"one file, zero new dependencies". CLAUDE.md repeats that reasoning. The schema
is two tables of `(id, type, JSON text)` — SQLAlchemy's ORM and query builder
buy comparatively little against a key/value shape like that, and the target
SMB deployment story is helped by fewer dependencies, not more.

**But Alembic buys something real, and it is about to be needed.** Task 0029
adds a node type and an edge type. More schema change will follow. Today a user
with an existing `.db` file has no upgrade path at all — `CREATE TABLE IF NOT
EXISTS` silently leaves an old file on the old shape, which is the quiet kind of
breakage that surfaces as corrupt data much later. That gap is genuine and worth
paying a dependency for, and Alembic is conventionally coupled to SQLAlchemy
metadata. Recording the trade-off here so it is a decision on the record rather
than drift.

Sequencing note: doing this **before** 0029 means 0029's schema change ships
with a migration instead of needing one retrofitted. That is the cheaper order.

## Acceptance Criteria

- [x] `sqlalchemy` and `alembic` added to `pyproject.toml` dependencies.
- [x] `SqliteGraphStore` reimplemented on SQLAlchemy Core or ORM, preserving the
      existing tables and indexes (`nodes`, `edges`, `edges_source`,
      `edges_target`, `nodes_type`).
- [x] **The `GraphStore` protocol is unchanged.** Callers — `cli.py`, `web.py`,
      `mcp_server.py`, `query.py`, `pipeline.py` — must need no edits. If they
      do, the port has leaked and the abstraction needs fixing, not the callers.
- [x] Behaviour is preserved exactly, including the Python-side dangling-endpoint
      guard in `add_edge` (SQLite foreign keys are off by default, so the
      `REFERENCES` clause is documentation; the guard must keep matching
      `InMemoryGraphStore`'s error messages verbatim).
- [x] The single serialization path is preserved — `node_to_dict`/`node_from_dict`
      /`edge_to_dict`/`edge_from_dict` stay the only route between domain model
      and storage, for both backends.
- [x] `save()`/`load()` remain JSON export/import so fixtures and the eval
      harness stay backend-agnostic.
- [x] Alembic initialized with a baseline migration matching the current schema,
      and a documented upgrade command. A pre-existing `.db` file written by the
      stdlib implementation must upgrade cleanly — cover that with a test, it is
      the case that actually protects users.
- [x] Opening a `.db` whose schema is *older* than the code fails with a clear
      message pointing at the upgrade command, rather than proceeding against a
      mismatched shape.
- [x] `InMemoryGraphStore` and the `.json` path are untouched. They are the
      fixture and test substrate and gain nothing from an ORM.
- [x] The existing store test suite passes unchanged against the new
      implementation — do not rewrite the tests to fit the port. If a test needs
      changing, that is a behaviour change and needs justifying.
- [x] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Do this before task 0029 if possible, so the `Process`/`part_of` schema change
lands as the first real migration rather than a retrofit.

Keep SQLAlchemy usage boring. The value here is migrations and a conventional
data layer, not clever ORM modelling — `properties` and `evidence_ids` stay JSON
text columns. Do **not** take this as licence to move graph traversal into SQL:
`query.py` owns traversal in Python deliberately, and splitting that logic across
two languages would be a significant architectural change needing its own task
and its own justification.

Update the "Graph store choice" entry in CLAUDE.md's Open Questions, which
currently states the stdlib-`sqlite3`/zero-dependency rationale as settled. It
should record what changed and why, so the next reader does not see the code and
the brief disagree.

Out of scope: Postgres or any other backend, connection pooling, and async. v1
is single-tenant and self-hosted (CLAUDE.md non-goals); a local SQLite file needs
none of it.
