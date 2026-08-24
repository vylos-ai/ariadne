# Ariadne — Project Brief for Claude Code

## What this is

An AI-assisted **process discovery** tool for forward-deployed automation work.

A consultant arrives at a company with a pile of unstructured evidence — emails,
interview transcripts, tickets, shadowing notes, stale process docs — and needs
to answer three questions fast: *what work actually recurs here, how is each kind
handled, and which of it can be automated today?*

Ariadne turns that evidence into an **evidenced matrix of work types × phases**.
Every cell is traceable to a verified quote. Every blank is a specific question
for a specific person. A completed row is already the spec for an automation.

**`docs/plan.md` is the authoritative design document.** This file summarises it
and governs how code lands. When the two disagree, `docs/plan.md` wins.

## Why it is shaped this way

The bottleneck in a real engagement is **not** building automations — that part
is fast. It is discovery: knowledge scattered across people, interviewed
serially, partial accounts held in one head, and no signal for when you are done.
Ariadne automates that first leg.

The structure is not discovered per client, because it is already known:
recurring work types, ranked by volume (human-run systems always produce a Pareto
distribution), each filled in against a small fixed set of phases.

## The core object

One matrix per engagement:

|  | classify | gather | decide | execute |
|---|---|---|---|---|
| **invoice query** · 412 · 28% | ● | ● | ● | ● → **automatable** |
| **PO change** · 201 · 14% | ● | ◐ human-only | ● | ● → **blocked** |
| **credit note** · 97 · 7% | ● | ◐ | ○ unknown | ● → **unassessed** |

- **Rows** — recurring work types, volume-ranked. Derived by clustering, then
  corrected by the consultant (merge / split / rename; the tool recounts).
- **Columns** — the four phases, **seeded as a default, not fixed**. The AI may
  propose splitting, renaming or adding one, but must say so and cite the
  evidence that demanded it. Deviations are never silent.
- **Cells** — a statement, an actor, a readiness class, citations, an as-of date.

**Two kinds of hole, never conflated.** `unknown` is a *discovery gap* — go ask
someone. `human_only` is a *capability gap* — that is the finding. If those look
the same in the UI, the tool is useless for both.

## Foundation vs. what the AI generates

| Fixed, boring, hard to get wrong | Generated per engagement |
| --- | --- |
| documents → spans → verified citations | the work-type taxonomy |
| the four seeded phases | cell statements, actors, readiness classes |
| the readiness rollup (computed, never stored) | proposed phase deviations |
| the six views | open questions and who to ask |

Keep the foundation small and near-impossible to get wrong. Everything above it
is disposable and regenerable.

## Citation verification — the property everything rests on

Documents are pre-sliced into addressable spans at ingest. The AI cites a span id
**and** quotes the supporting text verbatim. On write, the system checks the
quote actually occurs in that span (whitespace-normalised).

- Match → `verified`
- No match → `unverified`, **excluded from the readiness rollup**, surfaced in UI

**Never ask a model for character offsets.** It miscounts confidently, and a
wrong offset is silent corruption that looks like a good citation.

The quote-vs-span disagreement rate is a free, continuous hallucination metric on
every run. **It is the quality gate** — there is no gold-standard graph here.

## Readiness — computed, never stored

Per cell: `system_backed` | `human_only` | `unknown`. Per type:

- all cells `system_backed` → **automatable**
- any cell `unknown` → **unassessed**
- otherwise → **blocked**

**Never report a verdict that has not been earned.** `unassessed` exists
specifically so an unexplored type cannot masquerade as ready to automate — an
earlier version of this project reported "automatable" for a decision with no
data at all, because "every element is machine-accessible" is vacuously true of
zero elements.

Nothing computed here is ever written back as stored data. The tables say what
*is*; readiness says what *follows*.

## Evidence kinds

Three, tracked separately, same citation machinery:

- **`observation`** — what was seen or said (shadowing, interviews, real tickets)
- **`measurement`** — counted. Usually *derived* from clustering, so it is an
  estimate with a confidence, not a fact you can point at.
- **`assertion`** — what existing documentation claims. Often stale, often
  self-contradictory.

The kind travels with every claim. A cell backed only by a stale wiki must not
look like one backed by shadowing, and conflicts must be findable rather than
averaged away.

## Views

Six, all built in. **No view-spec language, no renderer compiler.**

1. **Pareto** — work types by volume, long tail collapsed
2. **Coverage** — the matrix, blanks lit up
3. **Type detail** — phases, statements, citations, readiness
4. **Conflicts** — assertion vs. observation disagreements
5. **Who to ask** — open questions grouped by person
6. **BPMN** — one work type per diagram

### BPMN is a projection, never the model

Generated from the matrix. **Never the editing surface, never the storage
schema.** Adopting BPMN as the schema would drag a process ontology back in
through the notation, and we would end up inferring gateway types from evidence
that cannot support them.

The entire vocabulary, and **it does not grow**: `lane` (from `cell.actor`),
`task` (a phase cell), `exclusiveGateway` (a `decide` cell's branches),
`sequenceFlow`, `startEvent`/`endEvent`. No boundary events, no message flows, no
subprocesses, no compensation. If the evidence cannot fill an element, leave it
absent rather than guessing — **a diagram with a visible hole is the product
working, not failing.**

One work type per diagram — 10–15 small ones, never a department-wide overview.
Rendered with `bpmn-js`, so **we write no layout code at all.**

## Non-goals — do not smuggle these back in

Entity resolution · a canonical process graph · a process ontology or node/edge
type registry · a temporal/supersede model · a graph database · a declarative
view-spec language · an execution runtime (Ariadne stops at the handoff spec) ·
BPMN beyond the five elements · a cross-type or department-wide overview diagram.

Each of these was considered and rejected with a reason recorded in
`docs/plan.md`. Ask before reopening one.

## Architecture

- **One database: Postgres**, via SQLModel, migrated by Alembic in
  `backend/app/alembic/versions/`. Retrieval here is search, not traversal —
  full-text plus `pgvector` over spans. There is no second store.
- **Engagement is a hard boundary.** Evidence, work types and matrix never cross
  it. This is a confidentiality requirement, not SaaS packaging. No
  cross-engagement querying, ever.
- **FastAPI** serves the API; the built frontend is served from the same origin
  by the same app, so there is one deployable and no CORS in the common case.
- **React + TypeScript + Vite**, TanStack Router/Query, Tailwind v4, shadcn/ui,
  plus `bpmn-js`. Colors come from the theme tokens in `frontend/src/index.css`,
  never from hardcoded palette classes.
- **A generated OpenAPI client** at `frontend/src/client/` — produced by
  `bash scripts/generate-client.sh`, never hand-edited.
- **LLM access via `pydantic-ai`**, provider-agnostic, configured in one place.

## Pipeline

1. **Ingest** — upload `.mbox`/`.eml`/`.csv`/transcripts/docs → extract text →
   chunk into addressable spans. Connectors (IMAP/Graph API) are deferred; keep
   the ingestion boundary clean so they can feed the same pipeline later.
2. **Cluster** — propose candidate work types with counts; the consultant
   corrects and the tool recounts.
3. **Fill** — per type, propose cell statements, actors, branches, citations and
   readiness classes.
4. **Verify** — check every quote against its span.
5. **Gaps** — blanks and `human_only` cells become open questions with a
   suggested person.
6. **Export** — per-type automation spec (`spec.json` + markdown). **Keep it
   vendor-neutral**: it must hand off equally well to any automation platform.

## Increments

| # | Deliverable |
| --- | --- |
| 0 | Repo skeleton, auth, engagement workspace with hard separation |
| 1 | Ingest → text → spans |
| 2 | Cluster → work types → human correction → Pareto view |
| 3 | Cells + citations + verification |
| 4 | Readiness rollup + coverage, conflicts, who-to-ask views |
| 5 | BPMN view (`bpmn-js` render + XML export) |
| 6 | Export automation spec |

**1–3 is the vertical slice to dogfood on real material before building 4
onward.**

---

# Engineering process (how code lands in this repo)

All development follows a strict red/green/refactor cycle enforced by specialized
subagents. Testing with pytest, linting and formatting with ruff, environments
and dependencies with uv, frontend with bun/Biome/Playwright, TUI kanban board
with textual.

The Python version is **not pinned here** — `requires-python` in
`backend/pyproject.toml` is the single source of truth. Never judge Python syntax
with a bare `python3`; that is usually an older interpreter.

## Layout

| Path | What lives there |
| --- | --- |
| `backend/app/api/routes/` | FastAPI routes |
| `backend/app/models.py` | SQLModel models |
| `backend/app/alembic/versions/` | Postgres migrations — the only Alembic tree |
| `backend/tests/` | Backend suite |
| `frontend/src/` | React app |
| `frontend/src/client/` | **Generated** OpenAPI client — never hand-edit |
| `scripts/` | Repo-level scripts, including the kanban board |
| `tests/` | Tests for repo-level tooling (`scripts/kanban.py`) |
| `.tasks/` | Task files driving the workflow |
| `docs/plan.md` | Authoritative design document |

## TDD workflow

1. **Claim the task** — orchestrator sets `status: in-progress`, `owner: tdd`
   **before** delegating.
2. **Derive a failing test from the acceptance criteria** — delegate to the `tdd`
   subagent. It confirms the test fails *behaviourally*, implements minimal code,
   falsifies the test against a deliberately broken implementation, refactors,
   runs tests + linter, and reports. It does NOT touch task frontmatter.
3. **Act on the report** — see the table below.
4. **Hand off for review** — orchestrator sets `status: review`,
   `owner: reviewer`, then delegates to the read-only `reviewer` subagent.
5. **Act on the verdict** — on `APPROVE`, set `done` and clear `owner`. On
   `REQUEST_CHANGES`, set `in-progress`/`owner: tdd` and re-delegate.
   - **WARNING-only verdicts may be accepted deliberately**, but only after
     confirming with the human, and the accepted warning and its reason go in the
     task file's prose body. CRITICAL findings are never overridden.
   - **Escalate on the second round trip.** If the same finding survives two
     `REQUEST_CHANGES` cycles, stop and surface it — that usually means the
     reviewer and the tdd agent disagree about whether the *test* is correct, and
     neither can settle that.

Never write implementation code before a test fails **for the right reason** — an
assertion failure describing the expected behaviour, not an `ImportError`,
`NameError`, a failed `tsc`, or a collection error.

## Handling the tdd report

| Report | Orchestrator action |
| --- | --- |
| **Success** | `status: review`, `owner: reviewer`, delegate to `reviewer` |
| **Blocked on spec** — criteria missing, vague or contradictory | `status: blocked`, clear `owner`, surface to the human. Do **not** re-delegate the same task file. |
| **Disputed test** — an existing test encodes an assumption the agent believes is wrong | `status: blocked`, clear `owner`, surface with the reasoning. The human decides. Do **not** instruct the agent to make it pass. |
| **Failure** — incomplete, red for ordinary reasons | `status: in-progress`, `owner: tdd`, re-delegate with the detail |

A red suite is not automatically a failure. A disputed test is a *successful*
outcome — it is what stops the design ossifying around a provisional assertion.

## Status writes belong to the orchestrator

**Only the orchestrator writes task frontmatter.** Subagents never change
`status` or `owner`, even when they could — the kanban board only stays live for
transitions made in the main loop. A subagent may edit a task file's prose body;
the frontmatter block is off-limits to it.

## Task management

Tasks live in `.tasks/` as `NNNN-short-description.md`. See `.tasks/_template.md`
for the frontmatter schema. **No `updated` field** — the board derives freshness
from file mtime.

**Acceptance criteria are mandatory.** A task with no stated criteria cannot be
delegated: the tdd subagent derives its tests from them, and a guessed criterion
produces a test and an implementation that are wrong in the same direction and
agree with each other forever.

Statuses: `backlog` → `todo` → `in-progress` → `review` → `done`, plus `blocked`.

## Test strategy

- **Outer loop first.** Pin behaviour at the outermost boundary that can observe
  it — Playwright for UI, the FastAPI test client for routes, direct invocation
  for scripts. Add inner unit tests only for genuinely tricky logic (parsing,
  arithmetic, state machines, edge-case-dense code).
- **Thin in the middle.** Strong outer loop, deliberately chosen inner tests,
  near-nothing in between. This is the shape that survives an agent rewriting
  large chunks of the interior, which is the normal case here.
- **A test must be able to fail.** Every new test is falsified against a
  deliberately broken implementation before it counts.
- **Adding a test requires a stated reason.** Coverage percentage is not one.
- **Mock only external things** — network, clock, randomness, paid APIs, LLM
  calls. A test asserting a mock was called tests wiring, not behaviour.
- **Never weaken a test to get green.** No `skip`/`xfail`/`skipif`/`test.skip`,
  no deletions, no renaming out of collection, no loosened assertions or widened
  tolerances. If a test is wrong it gets disputed and escalated, not silenced.
- **Wait on conditions, not durations.** No `sleep()`, no retry-until-pass.
- **Verify UI and projection work by driving the real artifact and looking at
  it.** A green spec and a blank screenshot have coexisted here before.

## Verification commands

```bash
uv run pytest                          # Repo-root suite (the green gate)
uv run ruff check .                    # Lint
uv run ruff format --check .           # Formatting (fails on drift)
```

All three must pass before a task moves to `review`.

```bash
# Backend (from backend/)
uv run pytest                          # Needs Postgres
bash scripts/test.sh

# Frontend (from frontend/)
bun run lint                           # Biome check + write
bun run build                          # Type-check and compile
bun run test                           # Playwright (needs the stack up)

# API surface (from the repo root)
bash scripts/generate-client.sh        # Regenerate frontend/src/client/

# Task board (from the repo root)
python scripts/kanban.py --simple
python scripts/kanban.py
```

**uv and lockfiles, no exceptions.** Every command needing the Python environment
goes through `uv run` — never create or activate a virtualenv by hand, never
`pip install`. Dependencies enter via `uv add` or `bun add`, which update the
manifest and lockfile together. Never hand-edit `uv.lock` or `bun.lock`; a
lockfile edit in a diff is a review finding. If the environment looks stale, run
`uv sync` before concluding anything is broken.

## Repo-specific rules

- **The generated client is generated.** Changing a route signature in
  `backend/app/api/` makes `frontend/src/client/` stale. Regenerate it.
- **Model changes need a migration** — an Alembic revision in
  `backend/app/alembic/versions/`.
- **Style through tokens.** Colors come from `frontend/src/index.css`.
- **`.env` is untracked** and holds real secrets. Configuration changes belong in
  `.env.example` with placeholder values.
- **Restart the stack with `docker compose up -d`**, not
  `--force-recreate <service>`.

## Conventions

- **YAGNI**: no unnecessary abstractions. Build what is needed now.
- **Functions over classes** unless a class is clearly warranted.
- **Flat over nested.**
- **No dead code**: delete it, do not comment it out.
- **Tests mirror code**: backend tests in `backend/tests/`, tooling tests in
  `tests/`, frontend unit tests beside the module as `*.test.ts`, Playwright
  specs in `frontend/tests/`.
- **Style is owned by the formatters**, not by this file. Run the tool rather
  than restating its rules.
