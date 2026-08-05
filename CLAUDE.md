# Process Layer — Project Brief for Claude Code

## What this is

An AI-native process knowledge system for companies whose processes are **not**
cleanly instrumented in an ERP/event log. Unlike classical process mining
(Celonis, SAP Signavio, ARIS), which reconstructs process graphs from clean,
timestamped system event logs, this tool builds process graphs from **messy,
human-generated sources**: emails, Slack/Teams threads, spreadsheets,
interview transcripts, meeting notes, screen recordings, tribal knowledge.

Target customer: mid-market / SMB companies that are too small, too
undigitized, or too cheap for Celonis-class tooling, but where "nobody fully
knows how our process actually works" is a real, expensive problem.

Core bet: **the graph is the source of truth. Every visualization (BPMN,
swimlane, Gantt, slide, markdown doc) is a projection generated on demand,
never hand-maintained.** The system optimizes first for AI-agent walkability,
second for human readability, and treats "pretty diagram" as a rendering
target, not a data model.

## Non-goals (explicitly out of scope for v1)

- Not competing with Celonis/Signavio on clean-ERP-log mining — assume no
  reliable event logs exist.
- Not building a general-purpose workflow automation/orchestration engine
  (n8n, Zapier already own that layer) — this is a *knowledge* layer, not an
  *execution* layer, though nodes should be able to carry action/tool
  bindings for future agent execution.
- Not a BPMN modeling tool. BPMN is one possible export, never the editing
  surface.
- ~~v1 is not multi-tenant SaaS — build single-tenant / self-hostable first,
  prove the extraction + graph quality, worry about SaaS packaging later.~~
  **Partly reversed 2026-08-05 (task 0042).** Ariadne moved onto the Vylos
  FastAPI template as its repo skeleton, and the template ships a full auth
  layer — users, JWT, signup, password recovery, an admin surface, all branded
  and tested. Adopting the template means adopting that, so **authentication
  landed early**: not because a trigger fired (see `docs/data-model.md` §5 for
  the triggers that were named in advance), but because it was already built
  and retrofitting auth later is more expensive than keeping it now.

  Stated honestly, because this is a cost, not a win: it pulls SaaS packaging
  ahead of proving extraction quality, which is the opposite of the ordering
  this non-goal existed to protect. Tasks 0038 and 0039 — both real bugs found
  in the first live extraction run — are still open while the login page works.
  Extraction quality remains the thing that decides whether this is worth
  building; auth is now simply present rather than earned.

  What did **not** change: **v1 is still single-tenant and self-hostable.**
  There is one Postgres database, one graph, no `tenant_id` anywhere. The
  intended multi-tenant shape is still database-per-tenant and still unbuilt
  (`docs/data-model.md` §4). Having user accounts is not having tenants.

## Architecture

### Two-layer storage model

1. **Graph store (source of truth)** — nodes and typed edges, queryable and
   traversable. A property graph, self-hosted on Neo4j (decided — see Open
   Questions); traversal is implemented in Python, not a query engine.
2. **Markdown vault (human + LLM projection)** — every node materializes as
   a markdown file with YAML frontmatter (structured properties) + prose +
   wiki-style links (`[[node-id]]`) to related nodes. Git-native, diffable,
   human-editable, and dual-purpose: it's both the documentation and the
   agent's retrieval context. Regenerated from the graph, or graph updated
   from edits to markdown (decide sync direction — see Open Questions).

Diagrams (BPMN-XML, mermaid, swimlane, slide deck) are generated on request
from a graph query result — never stored as the primary artifact.

### Two databases, stated deliberately

Since task 0042 there are two persistent stores and the line between them is
load-bearing (`docs/data-model.md` §1 is the long version):

- **Postgres, via SQLModel** — users, authentication, and application state.
  The template's `backend/app/models.py`, migrated by the template's Alembic
  tree at `backend/app/alembic/versions/`.
- **The graph store** — the process graph and nothing else. Every claim in it
  is evidence-backed. No user account, chat transcript or job record ever
  becomes a node.

**One Alembic tree survives**: the template's, for Postgres. Ariadne's own
Alembic tree (`backend/app/ariadne/alembic/`, the SQLite store's) was deleted
with that store in task 0040. A SQLModel change needs a revision in the
surviving tree; adding a node or edge type needs no migration at all, because
the graph store constrains `type` nowhere — in Neo4j a node type *is* a label,
and a new label needs no schema change.

The failure mode this separation exists to prevent is one-directional and
quiet: operational data leaking into the graph. An ungrounded process graph is
worse than none, because it looks authoritative.

### The application stack

The repo skeleton is the Vylos FastAPI full-stack template (task 0042). What
that brings, and what it means here:

- **FastAPI** serves the API; the built frontend is served from the same origin
  by the same app (`backend/app/main.py`), so there is one deployable and no
  CORS in the common case.
- **SQLModel + Pydantic + Postgres + Alembic** for users/auth/app state.
- **JWT auth**, signup, email-based password recovery, an admin surface.
- **React + TypeScript + Vite**, TanStack Router/Query, Tailwind v4 and
  shadcn/ui in `frontend/src/`. Colors come from the theme tokens in
  `frontend/src/index.css`, never from hardcoded palette classes.
- **A generated OpenAPI client** at `frontend/src/client/`. It is generated by
  `bash scripts/generate-client.sh` from the live schema — never hand-edited.
  Changing a route signature makes it stale.
- **Docker Compose + Traefik** for local and production; `deployment.md` and
  `development.md` are the template's guides.
- **Playwright** end-to-end tests in `frontend/tests/`, **pytest** everywhere
  else, and a GitHub Actions suite (`test-backend`, `test-docker-compose`,
  `playwright`, `pre-commit`).

The domain core at `backend/app/ariadne/` knows about none of this. It imports
no FastAPI, no SQLModel, no auth — it survived a simultaneous change of
database, web framework and UI technology precisely because it was kept
decoupled, and that property is worth protecting. The graph API router
(`backend/app/api/routes/graph.py`) takes an already-open `GraphStore` and
never learns which backend it got.

### Node types (initial schema)

- `Process` — a named business process; the container its steps belong to
- `ProcessStep` — an activity/task in a process
- `Decision` — a branch point with conditions
- `Role` — a person, team, or job function
- `System` — a tool/software involved (SAP, Excel, Outlook, Slack, etc.)
- `DataObject` — an artifact created/consumed (invoice, PO, contract)
- `Exception` — a known deviation/edge case from the "happy path"
- `Policy` — a rule or constraint governing a decision
- `Evidence` — a provenance node: source document, email thread, transcript
  excerpt, ERP record, interview quote

### Edge types (initial schema)

`triggers`, `requires`, `produces`, `owned_by`, `escalates_to`,
`depends_on`, `contradicts`, `supersedes`, `part_of`, `evidenced_by`

`part_of` scopes a `ProcessStep`/`Decision`/`Exception` to a `Process`, and
carries evidence like any other claim. `Role`, `System`, `DataObject` and
`Policy` are deliberately never `part_of` anything — they are shared across
processes, and that cross-process reach is the structure the graph exists to
expose. A node may be `part_of` more than one `Process`.

### Provenance is first-class, not metadata

Every edge and every non-trivial node property must be traceable to an
`Evidence` node. No silent LLM inference gets written into the graph without
a pointer to what it was inferred from. This is the trust boundary that
makes the graph usable by an agent — an ungrounded process graph is worse
than none, because it looks authoritative.

### Temporal / reification

Processes change. Don't overwrite — supersede. A fact ("Step X is owned by
Role Y") is itself a node that can be superseded by a later fact, so the
graph can answer "what was true as of March" and "what changed and why."
This matters more here than in classical process mining, because a lot of
what's being captured is tribal knowledge that drifts ("we used to do it
this way until Maria left").

## Pipeline (draft v1 scope)

1. **Ingestion** — connectors for email export, Slack/Teams export, CSV/
   spreadsheet upload, plain interview transcripts (start with file upload,
   not live API integrations, to keep v1 small).
2. **Extraction** — LLM-based entity/relationship extraction into the node/
   edge schema above, using structured prompts with the schema as hints
   (not rigid constraints) to avoid false categorization.
3. **Entity resolution** — collapse duplicate/near-duplicate entities
   (same person, same document, same step described two ways) into
   canonical nodes. This is the hardest and most important step — expect
   to spend disproportionate effort here.
4. **Graph assembly** — write resolved nodes/edges + evidence pointers to
   the graph store; materialize/update the markdown vault.
5. **Query/traversal layer** — hybrid retrieval: graph traversal for
   multi-hop questions, vector search for fuzzy semantic lookup, exposed as
   tools an agent (or a human via chat) can call.
6. **Projection/export layer** — on-demand rendering to BPMN-XML, mermaid,
   markdown summary doc, slide outline.
7. **Human-in-the-loop review** — every extracted fact should be easy for a
   human to confirm/correct/reject before it's treated as ground truth;
   corrections should count as evidence too.

## Suggested implementation phases

**Phase 0 — Spike / prove the core loop**
Take one real, messy process (pick something small: "how do we handle a
returned order"), manually gather the source material, and hand-build the
target graph + markdown vault to define what "good" looks like before
writing extraction code.

**Phase 1 — Extraction MVP**
LLM extraction from a single source type (start with plain text transcripts
or emails) into the schema. No UI yet — CLI/script that outputs graph +
markdown vault to disk. Validate against the Phase 0 hand-built gold
standard.

**Phase 2 — Entity resolution**
Add resolution logic across multiple documents/sources for the same
process. This is where most of the engineering effort should go.

**Phase 3 — Query + agent tool interface**
Expose graph traversal + hybrid search as callable tools (e.g. MCP server)
so a general-purpose agent (Claude, etc.) can answer "what happens when X"
questions grounded in the graph.

**Phase 4 — Projections**
BPMN/mermaid/markdown export from graph queries. This is presentation, do
it last.

**Phase 5 — Multi-source ingestion + review UI**
Broaden connectors, add the human-in-the-loop review/correction interface.

## Open questions to resolve before/during Phase 0

- Graph store choice: **decided and done 2026-08-05 — Neo4j**
  (`backend/app/ariadne/neo4j_store.py`, task 0040), reached over Bolt with the
  official driver. `sqlite_store.py`, `tables.py`, `migrations.py` and
  Ariadne's Alembic tree are deleted; the `ariadne upgrade` command went with
  them, because a graph store with no schema of its own has nothing to
  migrate.

  **Why SQLite went, given that its rationale was good.** The case for it was
  explicit: one file per graph, no server, a deployment an SMB can actually
  run, and no Cypher engine needed because all multi-hop traversal already
  lives in ~200 lines of Python BFS in `query.py`. That argument was correct
  *under its premise* — that the deployment baseline was a local CLI. Task 0042
  changed the premise. The baseline is now Docker Compose with Postgres and
  Traefik, and once a compose stack is what you ship, "avoids running a server"
  stops describing anything: adding a `neo4j` service is one more block in a
  file that already has four. Keeping SQLite would buy a serverless path nobody
  takes, at the cost of double-maintaining every schema change.

  **What Neo4j buys, and what it does not.** Not raw traversal — `query.py`
  works and **did not move to Cypher in task 0040**; that would be a separate
  architectural change needing its own justification, the same boundary task
  0035 drew when it declined to push traversal into SQL. What it buys is
  headroom: as queries get shapelier (all paths from any `Role` to an
  `Exception`, filtered by process, as-of a date) hand-rolled BFS stops being
  cheap, and the temporal/reification model in this brief stays tidy in Cypher
  and gets ugly in Python. Node types are Neo4j *labels* and edge types are
  Neo4j *relationship types* — not properties on a generic `:Node`/`:REL`, which
  would round-trip perfectly and forfeit the whole point, since Browser and
  Bloom colour by label and every Cypher pattern keys off relationship type. A
  shared `:AriadneNode` label rides alongside so the uniqueness constraint on
  `id` is declared once and `clear()` can empty Ariadne's graph without
  touching a co-tenant's. `Node.properties` is JSON-encoded into one string
  property (Neo4j values may not be nested maps); `evidence_ids` is stored as a
  native Neo4j list, so provenance stays queryable by hand.

  **`InMemoryGraphStore` and the `.json` format survive**, and are not a
  legacy path — they are the test substrate and the gold-standard fixture
  format, and one file that diffs in git is exactly right for a Phase 0
  gold standard.

  `graph_store.open_store(location)` picks the backend from the location, so
  the CLI, the MCP server and the graph API router never learn which one they
  got. A `bolt://`/`neo4j://` (or `+s`/`+ssc`) scheme is checked *before* the
  suffix — a server has no suffix, and `Path("bolt://host:7687").suffix` is a
  meaningless answer rather than an absent one — then `.json` →
  `InMemoryGraphStore`. Credentials come from the environment
  (`NEO4J_USER`/`NEO4J_PASSWORD`, read by `neo4j_store.env_auth()`), never from
  the URI and never from `app.core.config.Settings`: the domain core is
  web-agnostic, and making the CLI need a Postgres DSN to open a graph would
  break that.

  **Rejected, and why, so it is not re-litigated.** Kùzu — the embedded-graph
  option this question originally favored — was archived by its vendor in
  October 2025. A Postgres graph extension: it would collapse to one database,
  but at the cost of the hard line between operational and evidence-backed data
  that `docs/data-model.md` §1 is built on, and it buys no tooling.

  **Licensing, still open** (see the positioning question below): Neo4j
  Community Edition is GPLv3, Enterprise is commercial. Talking to a separate
  server over Bolt is the normal arrangement and is not generally treated as
  derivative work, but *bundling* Neo4j into a self-hosted distribution needs a
  real answer before that is offered.
- Sync direction between graph and markdown vault: is markdown always
  regenerated from the graph (safer, but loses "just edit the file" appeal),
  or can humans edit markdown directly and have it re-parsed back into the
  graph (more natural, harder to keep consistent)? Recommend: graph is
  canonical, markdown is regenerated, but diffs are surfaced clearly so
  edits aren't silently lost.
- Evaluation: how do we measure extraction/resolution quality against the
  Phase 0 gold standard? Needs a lightweight eval harness early, not bolted
  on later.
- Licensing/positioning: standalone product vs. a feature that becomes an
  onboarding/consulting wedge (see prior discussion — plausible the durable
  business is "helps a company graduate to a point where classical process
  mining even works," not a forever-platform).
  Two constraints now bear on this and did not before, so the question is
  narrower than it was but still open:
  - The repo skeleton is MIT-licensed code from
    `full-stack-fastapi-template` (task 0042). That notice must travel with any
    distribution; it is retained in `THIRD-PARTY-NOTICES.md`. MIT is permissive,
    so this constrains attribution, not choice.
  - Neo4j Community Edition is GPLv3 (task 0040). Talking to a separate server
    over Bolt is fine; *bundling* it into a self-hosted distribution needs a
    real answer.
  There is deliberately **no root `LICENSE` file** — adding one would answer
  this question by accident. Add it when the answer is made on purpose.

## Working agreement for Claude Code sessions

- Default to small, runnable increments — favor a working CLI script over a
  half-built UI.
- Every extraction/resolution change should be checked against the Phase 0
  gold-standard graph before moving on.
- Keep provenance wiring in from the start of Phase 1 — don't bolt it on
  later, it changes the schema.
- Ask before introducing a new node/edge type not listed above — keep the
  schema deliberately small until real data forces an extension.

---

# Engineering process (how code lands in this repo)

Ariadne is built on an agentic TDD workflow for Python 3.14. All development
follows a strict red/green TDD cycle enforced by specialized subagents. Testing
with pytest, linting with ruff, frontend with bun/Biome/Playwright, TUI (kanban
board) with textual. The project brief above says *what* to build; this section
governs *how* changes are made.

## Layout

| Path | What lives there |
| --- | --- |
| `backend/app/ariadne/` | The domain core — schema, extraction, resolution, query, vault, export, eval, CLI, MCP server. Knows nothing about HTTP, Postgres or auth. |
| `backend/app/api/routes/` | FastAPI routes: the template's login/users/utils plus `graph.py` |
| `backend/app/models.py` | SQLModel user models (Postgres) |
| `backend/app/alembic/versions/` | Postgres migrations — the only Alembic tree in the repo |
| `backend/tests/ariadne/` | The domain suite |
| `backend/tests/fixtures/` | Gold standard and source documents |
| `frontend/src/` | React app (TanStack Router + Query, shadcn/ui, Tailwind v4) |
| `frontend/src/client/` | **Generated** OpenAPI client — never hand-edit |
| `scripts/` | Repo-level scripts, including the kanban board |
| `tests/` | Tests for repo-level tooling (`scripts/kanban.py`) |
| `.tasks/` | Task files driving the workflow |

## TDD workflow

Every code change follows this process:

1. **Claim the task** — orchestrator sets `status: in-progress`, `owner: tdd`
   **before** delegating.
2. **Write a failing test first** — delegate to the `tdd` subagent for feature
   work. It writes a failing test, implements minimal code, runs the tests +
   linter, and reports back. It does NOT touch task frontmatter.
3. **Hand off for review** — orchestrator sets `status: review`,
   `owner: reviewer`, then delegates to the `reviewer` subagent. It is read-only
   and runs on a lighter model tier in its own cleared context. It does NOT
   modify files or task status — it returns a verdict.
4. **Act on the reviewer's verdict** — orchestrator responsibility, and easy to
   forget:
   - The reviewer's final line is `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.
   - On `APPROVE`: set the task's `status` to `done` and clear `owner`.
   - On `REQUEST_CHANGES`: set `status: in-progress`, `owner: tdd`, re-delegate
     to the `tdd` subagent with the findings; the cycle repeats.

Never write implementation code before a failing test exists.

## Status writes belong to the orchestrator

**Only the orchestrator writes task frontmatter.** Subagents never change
`status` or `owner`, even when they could.

The kanban board reflects state in real time only for changes the orchestrator
makes. Subagents branch off into their own context — their file writes land, but
the board and the orchestrator's picture of the run drift out of sync until the
subagent returns. Keeping every transition in the main loop keeps the board live
and keeps one agent holding the whole picture.

Practical consequence: update the task file *around* each delegation — set the
new status before spawning the subagent, and apply the outcome after it returns.
Do not assume a subagent moved a task; it did not. A subagent may edit a task
file's prose body (checking off acceptance criteria, appending notes); the
frontmatter block is off-limits to it.

## Task management

Tasks live in `.tasks/` as markdown files with YAML frontmatter.

- **Naming**: `NNNN-short-description.md` (e.g., `0001-add-login.md`)
- **Template**: See `.tasks/_template.md` for the required frontmatter schema
- **Statuses**: `backlog` → `todo` → `in-progress` → `review` → `done`
- **`updated` is a real field here.** The template Ariadne is built on drops it
  in favour of file mtime; Ariadne keeps it, because all 43 existing task files
  carry it and mtime does not survive a fresh clone. The orchestrator maintains
  it alongside `status`.

Task status transitions are made **exclusively by the orchestrator** — see
"Status writes belong to the orchestrator" above:
- `in-progress` (and `owner: tdd`) before delegating to `tdd`
- `review` (and `owner: reviewer`) after `tdd` reports success, before
  delegating to `reviewer`
- `done` (and `owner` cleared) when the reviewer returns `VERDICT: APPROVE`
- back to `in-progress` / `owner: tdd` on `VERDICT: REQUEST_CHANGES`

## Verification commands

The repo-root suite is the green gate. It runs the domain core, the graph API
router and the kanban tooling — none of which need Postgres or secrets. The
graph-store conformance suite does need a **live Neo4j**, and skips loudly
without one:

```bash
docker compose up -d --wait neo4j      # then: set -a; source .env; set +a
```

Skipping is right locally and wrong in CI, so the CI workflow sets
`ARIADNE_REQUIRE_NEO4J=1`, which turns the skip into a hard failure — a backend
whose conformance tests silently skip is not a tested backend.

```bash
uv run pytest                          # Run the repo-root suite
uv run ruff check .                    # Lint check
uv run ruff format --check .           # Formatting check (fails on drift)
uv run ruff format .                   # Format code
```

All three must pass before a task moves to `review`:

```bash
uv run pytest && uv run ruff check . && uv run ruff format --check .
```

Narrower loops, run only what your change affects:

```bash
# Domain core (from backend/)
uv run pytest tests/ariadne            # Fast loop on app/ariadne/**
bash scripts/test.sh                   # Adds the auth/user suite — needs Postgres

# Frontend (from frontend/)
bun run lint                           # Biome check + write
bun run build                          # Type-check and compile
bun run test                           # Playwright end-to-end (needs the stack up)

# API surface (from the repo root)
bash scripts/generate-client.sh        # Regenerate frontend/src/client/

# Task board (from the repo root)
python scripts/kanban.py --simple      # View task board (plain text)
python scripts/kanban.py               # View task board (TUI)

# The Ariadne CLI (from the repo root)
uv run ariadne --help
uv run ariadne query backend/tests/fixtures/returned_order/gold_graph.json find return
```

`agents` is a default dependency group, so plain `uv run pytest` and
`python scripts/kanban.py` work at the root without `--group agents`.

Formatter conventions are pinned in `[tool.ruff.format]` in both
`pyproject.toml` and `backend/pyproject.toml` (double quotes, spaces, LF, line
length 88) so style stays identical across subagent-authored files. `mypy
--strict` and `ty` currently **exclude** `app/ariadne/**` — annotating the
transplanted core to strict is its own follow-up task.

## Repo-specific rules

- **The generated client is generated.** Changing a route signature in
  `backend/app/api/` makes `frontend/src/client/` stale. Regenerate with
  `bash scripts/generate-client.sh` — never edit it by hand.
- **Model changes need a migration.** A new or altered SQLModel field requires
  an Alembic revision in `backend/app/alembic/versions/`. Adding a *graph* node
  or edge type needs no migration.
- **Style through tokens.** Colors come from the theme variables in
  `frontend/src/index.css`. Hardcoded Tailwind palette classes bypass dark mode
  and the brand palette.
- **`.env` is untracked** and holds real secrets. Configuration changes belong
  in `.env.example` with placeholder values.
- **Restart the stack with `docker compose up -d`**, not
  `--force-recreate <service>` — the latter can leave dependency containers
  created but not started.
- **Do not couple the domain core to the stack.** If a change needs
  `extraction.py`, `resolution.py`, `query.py` or `schema.py` to learn about
  HTTP or a database, something has gone wrong.

## Conventions

- **YAGNI**: No unnecessary abstractions. Build what's needed now.
- **Functions over classes**: Unless a class is clearly warranted.
- **Flat over nested**: Keep module structure simple.
- **No dead code**: Delete unused code, don't comment it out.
- **Tests mirror code**: domain tests in `backend/tests/ariadne/`, API tests in
  `backend/tests/api/`, tooling tests in `tests/`.
