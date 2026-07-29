# Data model

Status: **living document**. Records decisions and their reasoning so they stay
decisions rather than drift. Last updated 2026-07-29.

This is not a specification of code that exists. Some of it describes what is
built; more of it records what is deliberately *not* built yet, and what would
have to be true before it should be. Where something is undecided, that is
stated rather than papered over.

CLAUDE.md holds the product brief and the process-graph schema. This document
holds the system-level shape around it: what data exists besides the graph,
where it lives, and how tenancy and identity are expected to work.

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

Only the graph store. Operational data has no home:

- `log.md` (task 0028) is the only operational record, and it is an append-only
  markdown file in the vault — deliberately, because it is a human-readable
  audit trail, not a queryable store.
- Ingestion outcomes (task 0036) are reported to stdout and summarised into one
  `log.md` entry per batch. Nothing is queryable after the process exits.

That is adequate for a single-tenant CLI tool and inadequate the moment the UI
can trigger work (tasks 0033, 0034).

---

## 2. Graph store

**Decided and built.** SQLite via SQLAlchemy Core + Alembic
(`src/ariadne/sqlite_store.py`, `tables.py`, `migrations.py`; tasks 0023, 0024,
0035).

The physical schema is deliberately dumb: two tables, `nodes` and `edges`, each
storing `type` as bare text and `properties`/`evidence_ids` as JSON text
columns. All traversal lives in Python in `query.py`. The store needs to be
durable, indexed key/value storage — not a query engine — so there is no
relational model of the domain to write down here. The domain model is
`src/ariadne/schema.py`, documented in CLAUDE.md.

Consequence worth knowing: **adding a node or edge type needs no migration**
(confirmed in task 0029). `type` has no check constraint. Migrations exist for
changes to the physical shape, which are rarer.

`graph_store.open_store(path)` selects the backend by suffix — `.json` →
`InMemoryGraphStore`, `.db`/`.sqlite` → `SqliteGraphStore` — so callers never
know which they have. The `.json` path is the test and fixture substrate and
stays that way.

**One graph = one file.** This is already, in practice, a workspace boundary.

---

## 3. Operational store

**Not built. Not yet needed. Shape sketched here so it is not invented three
times in three tasks.**

Three backlog tasks imply operational state with nowhere to live:

| Entity | Implied by | Holds, roughly |
|---|---|---|
| User | 0033, 0034 | identity of a person using the service |
| Ingestion run | 0036 | what was ingested, when, outcome per document, cost |
| Chat session | 0034 | transcript, linked graph nodes cited |
| Human assertion | 0033 | who asserted what, when — the operational half of human-asserted `Evidence` |

Positions taken now, cheap now and expensive later:

- **It is a separate database from the graph**, not extra tables in the graph
  store. The graph file should stay portable, diffable, and shareable without
  dragging user accounts and chat logs along.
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

CLAUDE.md's non-goals are explicit that v1 is single-tenant and self-hostable.
This section records the intended shape so today's work does not foreclose it.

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

**Deferred. Not "forgotten" — deferred, with named triggers.**

A user here means a person using the service. This is unrelated to the `Role`
node type; see §6.

Deferral is safe today because every current assumption points the same way:
single-tenant, self-hosted, `ariadne serve` binds a local port, and writes are
opt-in and off by default (task 0033). Nobody is exposed. A user table without
authentication would record a name nobody verified.

**Authentication becomes mandatory at any of these — whichever comes first:**

1. `serve` becomes reachable beyond localhost, or any hosted deployment exists.
2. More than one person shares an instance.
3. Human-asserted evidence (task 0033) needs to be *trustworthy* rather than
   merely labelled.

Trigger 3 is the one to watch. The first two are deployment decisions made
deliberately; trigger 3 arrives disguised as a feature. An unauthenticated
"David asserted this" is a string anyone can type, and provenance is the one
thing in this system that cannot afford to be decorative. The moment human
assertions are load-bearing — relied on in queries, shown as grounding, treated
as ground truth by an agent — unauthenticated attribution is actively
misleading, worse than no attribution at all.

**Consequence for task 0033, actionable now at no cost:** build attribution as a
*reference* that can later resolve to a user row, not as a free-text name. The
attribution works today; the table arrives when authentication exists to make it
mean something.

Out of scope until a trigger fires: sessions, password storage, SSO, roles and
permissions, audit logging of access.

---

## 6. `Role` is not a user

Worth stating explicitly because the two are easy to conflate and the conflation
is damaging.

- **`Role`** is a node type in the process graph: a job function such as
  "Returns Clerk". It is extracted from documents, evidence-backed, and exists
  whether or not any specific person is employed today.
- **User** is an account in the operational store: someone who logs in and
  asserts things.

Conflating them puts unverified account data inside a provenance graph and makes
process facts depend on who happens to have an account. "David *is* a Returns
Clerk" is a real and useful mapping — but it is a link between two stores, not
one table doing both jobs. Undecided and not urgent.

---

## 7. Open questions

- Does an operational store need to be queryable, or is `log.md` + stdout
  enough? Do not build until something reads it.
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
