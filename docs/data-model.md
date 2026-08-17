# Data model

Status: **living document**. Records decisions and their reasoning so they stay
decisions rather than drift. Last updated 2026-08-17.

This is not a specification of code that exists. Some of it describes what is
built; more of it records what is deliberately *not* built yet, and what would
have to be true before it should be. Where something is undecided, that is
stated rather than papered over.

CLAUDE.md holds the product brief. **`docs/process-model.md` holds the
process-graph schema** — the tree/DAG model adopted 2026-08-17 (tasks 0062,
0063), and it is authoritative for node types, edge types and predicates. This
document holds the system-level shape around both: what data exists besides the
graph, where it lives, and how tenancy and identity are expected to work.

---

## 1. Two stores, one hard line

There are two categories of data, and keeping them apart is the single most
important decision in this document.

**The graph store holds evidence-backed process facts.** Nodes and typed edges
describing how the business actually works, every non-trivial claim traceable
to an `Evidence` node. This is the source of truth CLAUDE.md is built around,
and its value depends entirely on everything in it being grounded.

**The operational store holds who/when/what-ran.** Users, ingestion runs, chat
sessions, job outcomes. None of it is a claim about a business process. None of
it is evidence.

The line matters because the failure mode is one-directional and quiet:
operational data leaking into the graph. A chat transcript stored as nodes, a
user account materialised as a `Role`, an ingestion run recorded as an
`Evidence` node — each is individually plausible and collectively destroys the
property that makes the graph usable by an agent. An ungrounded process graph
is worse than none, because it looks authoritative.

Rule of thumb: **if it would be wrong to cite it as evidence for how the
business works, it does not belong in the graph.**

### What exists today

Both stores now exist, but the operational one holds only users:

- **The graph store** — as described throughout this document.
- **Postgres, via SQLModel** — arrived with the FastAPI template in task 0042.
  It holds exactly one table's worth of domain: `User` (§5). Ingestion runs,
  chat sessions and human assertions still have no home (§3).
- `log.md` (task 0028) is still the only record of what ran, and it is an
  append-only markdown file in the vault — deliberately, because it is a
  human-readable audit trail, not a queryable store.
- Ingestion outcomes (task 0036) are reported to stdout and summarised into one
  `log.md` entry per batch. Nothing is queryable after the process exits.

So the *shape* of §3 is now settled — there is a relational database to put
operational tables in — while the tables themselves remain unbuilt. That is
still adequate until the UI can trigger work (tasks 0033, 0034).

---

## 2. Graph store

**Neo4j** (`backend/app/ariadne/neo4j_store.py`, task 0040), over Bolt. It
replaced the SQLite store built in tasks 0023/0024/0035, whose files
(`sqlite_store.py`, `tables.py`, `migrations.py` and Ariadne's Alembic tree)
are deleted. The full reasoning for the reversal is CLAUDE.md's "Graph store
choice" entry; the short version is that task 0042 made Docker Compose the
deployment baseline, which is exactly the premise SQLite's "no server to run"
argument depended on.

What holds either way, and is the reason this was a small change:

- All traversal lives in Python in `query.py` and **stays there**; moving it to
  Cypher would be a separate architectural decision.
- **Adding a node or edge type needs no migration** (confirmed in task 0029).
  `type` is constrained nowhere — in Neo4j a node type *is* a label and an edge
  type *is* a relationship type, and neither needs declaring in advance.
- `graph_store.open_store(location)` selects the backend from the location, so
  callers never know which they have: a `bolt://`/`neo4j://` scheme (checked
  first, since a server has no suffix) → `Neo4jGraphStore`, `.json` →
  `InMemoryGraphStore`.
- **`InMemoryGraphStore` and `.json` survive** as the test substrate and the
  gold-standard fixture format.

Storage shape, for anyone reading the graph in Browser rather than through the
store: a node carries `:AriadneNode` plus its `NodeType` label, a string `id`,
a JSON-encoded `properties` string (Neo4j property values may not be nested
maps), a native list `evidence_ids`, and a `seq` integer that preserves
insertion order — the `GraphStore` contract is order-preserving and Neo4j
guarantees no scan order. Relationships carry `evidence_ids` and `seq` too.

Plus one **derived** property, `name` (task 0045). Cypher cannot see into the
JSON `properties` string, so before it existed `MATCH (n) WHERE n.name CONTAINS
'RMA'` was impossible and Browser captioned every node with `evidence_ids`.
`add_node` therefore lifts `labels._node_label(node)` — the same label the REST
API and the vault show — to a top-level property. It is a *projection*, not a
second source of truth:

- rewritten on **every** node write (`SET n.name = $name`, with `null` when the
  label is empty, which deletes the property) so it cannot drift, and so a node
  with no usable label key carries no `name` at all rather than `""` — Browser
  then falls back to `id`, which beats an empty caption;
- never read back — `_node_from_record` ignores it, so it stays out of the
  domain model and the conformance suite's Neo4j-vs-in-memory graph equality
  still holds.

**Migrating a graph written before 0045**: re-write the nodes through the
store. `add_node` is an upsert and `seq` is `ON CREATE` only, so order, edges
and properties are untouched:

```bash
uv run python -c "
from app.ariadne.graph_store import open_store
store = open_store('bolt://localhost:7687')
for node in store.all_nodes():
    store.add_node(node)
"
```

(A pure-Cypher backfill would have to parse the JSON blob, which needs APOC —
and the key-fallback order lives in `labels.py` anyway, so Python is the one
place it should be spelled.) Re-ingesting from source works too.

### Why every node still carries `:AriadneNode`

Browser colours by label, and because every node type shares `:AriadneNode`
it draws the whole graph one colour. **Dropping the shared label is the wrong
fix**, and it is the fix everyone reaches for first:

- `:AriadneNode` is what lets a **single global uniqueness constraint on `id`**
  be declared. Per-label constraints are strictly weaker — they permit two
  nodes with the same `id` under different labels, which `InMemoryGraphStore`
  (a dict keyed by `id`) cannot represent. That is a real divergence between
  backends, dressed up as a styling preference.
- It is also what lets `clear()` and every read scope to Ariadne's graph
  without touching a co-tenant's data in the same database.

Colour is a presentation concern, so it is fixed in the presentation layer:
`docs/neo4j-browser.grass` is a Browser style sheet giving each `NodeType` its
own colour and a `{name}` caption (drop it on Browser's gear → Graph
Stylesheet). Browser applies matching rules in file order with later ones
winning, so the file declares `node.AriadneNode` first and lets the type rules
override it. Clicking a type in Browser's legend and restyling by hand reaches
the same place; the file just makes it repeatable. None of this affects the
React graph view, which gets its labels from the REST API.

The domain model is `backend/app/ariadne/schema.py`, documented in CLAUDE.md.

**One graph = one workspace.** With a file that was literally true and made the
boundary obvious. With a server it becomes a database/namespace rather than a
path, which does not change the boundary but does mean it has to be stated
rather than inferred from the filesystem.

---

## 3. Operational store

**Partly built since task 0042: Postgres exists, and `User` is in it. The rest
is still unbuilt and not yet needed.** Shape sketched here so it is not invented
three times in three tasks.

Backlog tasks imply operational state with nowhere to live:

| Entity | Implied by | Holds, roughly |
|---|---|---|
| User | 0033, 0034 | identity of a person using the service — **built**, see §5 |
| Ingestion run | 0036 | what was ingested, when, outcome per document, cost |
| Chat session | 0034 | transcript, linked graph nodes cited |
| Human assertion | 0033 | who asserted what, when — the operational half of human-asserted `Evidence` |

Positions taken now, cheap now and expensive later:

- **It is a separate database from the graph**, not extra tables in the graph
  store. Settled in practice by task 0042: Postgres for operational data, the
  graph store for the graph. The graph should stay portable, diffable, and
  shareable without dragging user accounts and chat logs along.
- **Chat transcripts are not graph nodes** (task 0034 already rules this).
  If a chat exchange produces a fact worth keeping, a human confirms it and it
  is written as human-asserted `Evidence` — the transcript itself stays
  operational.
- **`log.md` stays.** It is the human-readable audit trail and it is good at
  that. An operational store would complement it, not replace it.

Undecided, deliberately: whether ingestion runs need to be queryable at all, or
whether `log.md` plus stdout remains sufficient. Do not build this table until
something actually needs to read it.

---

## 4. Tenancy

**Decided: database per tenant. Not built, and not needed for v1.**

**Unchanged by the arrival of authentication.** Task 0042 brought users, JWT and
an admin surface (§5), and none of that is tenancy. There is one Postgres
database, one graph, and no `tenant_id` anywhere. CLAUDE.md's non-goal that v1
is single-tenant and self-hostable still stands — only the "no auth yet" half of
it moved. This section records the intended shape so today's work does not
foreclose it.

One graph per file is already a workspace boundary, so the natural multi-tenant
path is one database per tenant, with a small control-plane database above them
for tenant → database routing if a hosted offering ever exists.

**Rejected: `tenant_id` columns with row-level filtering.** Not because it does
not work, but because of where the cost falls. Adding the column is a trivial
Alembic migration; the expense is every query that must filter on it, every API
route that must check it, and the fact that a single missed filter is a
cross-tenant data leak rather than a bug. Database-per-tenant makes isolation
structural instead of a thing every future query has to remember.

**Alembic does not make tenancy easy to retrofit.** It makes schema migration
easy, which is the cheap part. This is recorded because the opposite is an easy
assumption to make once migrations are in place.

Costs of database-per-tenant, accepted with eyes open: cross-tenant analytics
become genuinely hard, and a migration must be applied to N databases rather
than one. Both are acceptable for the SMB target, where a tenant is one company
with one graph.

---

## 5. Users and authentication

**Built, as of task 0042. It arrived early, and not because a trigger fired.**

A user here means a person using the service. This is unrelated to the `Role`
node type; see §6.

### What was here before, and why it changed

This section previously read "deferred, with named triggers". The triggers were:
(1) the server becomes reachable beyond localhost or any hosted deployment
exists; (2) more than one person shares an instance; (3) human-asserted evidence
(task 0033) needs to be *trustworthy* rather than merely labelled. **None of
them fired.**

What happened instead is that Ariadne moved onto the Vylos FastAPI template as
its repo skeleton, and the template already ships users, JWT, signup, password
recovery and an admin surface — built, branded and tested. Adopting the skeleton
means adopting them. The alternative was to rip working auth out and put it back
later at higher cost.

Recording this plainly rather than retconning the triggers into having fired:
**auth is present, not earned.** It pulls SaaS packaging ahead of proving
extraction quality, which is what the deferral existed to protect. Tasks 0038
and 0039 — bugs from the first live extraction run — were open while the login
page worked; both closed on 2026-08-06.

The triggers themselves were not wrong and are still the right list; they are
now moot rather than met.

### The model

`backend/app/models.py`, one table, deliberately small:

| Field | Notes |
|---|---|
| `id` | UUID primary key |
| `email` | unique, indexed, the login identity |
| `hashed_password` | bcrypt via `app.core.security`; never a plaintext column |
| `full_name` | optional display name |
| `is_active` | disable an account without deleting it |
| `is_superuser` | the only authorization concept that exists |
| `created_at` | timezone-aware |

Authentication is JWT bearer tokens issued by `/api/v1/login/access-token`;
`app/api/deps.py` resolves `CurrentUser` and `get_current_active_superuser`.
Password recovery goes out by email. Schema changes go through the template's
Alembic tree at `backend/app/alembic/versions/`.

There are **no roles or permissions beyond `is_superuser`**, no SSO, no audit
logging of access, and no per-object authorization. Those remain out of scope.

### How this relates to the graph: it does not

This is the point of the section, and it is a deliberate non-relationship.

**Users live in Postgres. The graph lives in the graph store. Nothing joins
them.** There is no `owner_id` on a node, no user-scoped graph query, no foreign
key in either direction. §1's hard line is unchanged, and a user account
materialising as a `Role` node remains the exact failure this document exists to
prevent.

The graph API router (`backend/app/api/routes/graph.py`) is **currently
unauthenticated** and read-only. It takes an already-open `GraphStore` from
`settings.GRAPH_STORE` and never learns which backend it got. Whether it should
require a login is an open question (§7), not an oversight — it is read-only, it
exposes no user data, and the deployment is single-tenant.

### What is and is not multi-tenant

**Not multi-tenant.** One Postgres database, one graph named by a single
`GRAPH_STORE` setting, no tenant concept in any model. Every user of an instance
sees the same graph. Two users are two accounts on one deployment, not two
customers.

The intended multi-tenant shape is still database-per-tenant (§4) and still
unbuilt. Having accounts is what makes it *possible* to build; it is not a step
towards it.

### Trigger 3 is still live

Human-asserted evidence (task 0033) is still unbuilt, and authentication existing
does not by itself make attribution trustworthy — the assertion has to actually
carry the authenticated user's identity. The advice stands: **build attribution
as a reference that resolves to a user row, not as a free-text name.** The
difference now is that the user row exists to point at.

---

## 6. `Role` is not a user

Worth stating explicitly because the two are easy to conflate and the conflation
is damaging.

- **`Role`** is a node type in the process graph: a job function such as
  "Returns Clerk". It is extracted from documents, evidence-backed, and exists
  whether or not any specific person is employed today.
- **User** is a row in Postgres (§5): someone who logs in and asserts things.

Conflating them puts unverified account data inside a provenance graph and makes
process facts depend on who happens to have an account. "David *is* a Returns
Clerk" is a real and useful mapping — but it is a link between two stores, not
one table doing both jobs. Undecided and not urgent.

Now that `User` actually exists (§5), the conflation is cheap to commit by
accident — a `user_id` property on a `Role` node would look harmless and would
put unverified account data behind the evidence boundary. It stays a
cross-store link if it is ever built.

---

## 7. Open questions

- Does the graph API router need authentication? It is read-only and exposes no
  user data, but it is mounted in an app that has a login (§5).
- Do ingestion runs need to be queryable, or is `log.md` + stdout enough? There
  is a Postgres database to put them in now; that is not a reason to. Do not
  build until something reads it.
- If a user edits the markdown vault directly, does it flow back to the graph?
  Open in CLAUDE.md; current recommendation is graph-canonical with edits
  surfaced as diffs.
- How does a user↔`Role` mapping work once users exist? (§6)
- Does a `Process` node (task 0029) eventually become the workspace boundary
  instead of the file, once one graph holds many processes?

## Changing this document

Update it when a decision is made or reversed, not when code changes. Each entry
should say what was decided, why, and what was rejected — a decision without its
rejected alternative tends to get re-litigated. Promote a section to a task in
`.tasks/` when it needs building; leave it here while it is still shape.
