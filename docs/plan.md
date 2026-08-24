# Ariadne v2 — AI-assisted process discovery for forward-deployed work

## Context

The original Ariadne bet that a generic graph schema could describe business
processes, and that every view would be a projection of that canonical graph.
Two months and 57 tasks in, the repo's own history falsified it:

- The ontology was re-derived twice, and both times the forcing function was the
  *renderer*, not the data. `docs/process-model.md` §1 records this: `model.ts`
  invented a `SPINE_TYPES`/`SHARED_TYPES` split purely to draw the graph, and
  that split was then promoted into the data model as tree/DAG.
- `frontend/src/components/Graph/` grew to ~3,500 lines — larger than the entire
  domain core — across 5,733 additions and 1,920 deletions. Flow mode: built,
  rejected, deleted. Label decluttering: built, rejected, deleted. Force tuning:
  built, reverted, then made moot.
- The whole ontology rests on 113 lines of source text across three fixture
  documents and one process.
- Task 0063 deleted `baseline.py`, the offline eval gate. Task 0066 never
  restored it. There is currently **no extraction quality gate at all** — the one
  thing CLAUDE.md names as deciding whether the project is worth building.

The re-scope came from describing the actual consulting engagement. The
deliverable is not a diagram: clients receive a reshaped classification and
working automations, in one to two weeks. Automation is the *fast* part. The
bottleneck is discovery — knowledge scattered across people, interviewed
serially, held partially in the consultant's head, with no way to know what is
still missing. **That** is what to automate.

That reframing collapses the problem. There is no universal process ontology to
discover, because the structure is already known: recurring work types, ranked
by volume, each filled in against a small fixed set of phases.

Old repo is a learning step. Nothing is carried over except domain-neutral
scaffolding.

## What Ariadne v2 is

A harness for turning scattered, unstructured evidence into an **evidenced
matrix of work types × phases**, where every cell is traceable to a verified
quote, every blank is a specific question for a specific person, and a completed
row is already the spec for an automation.

## The core object

One table per engagement:

|  | classify | gather | decide | execute |
|---|---|---|---|---|
| **invoice query** · 412 · 28% | ● | ● | ● | ● → **automatable** |
| **PO change** · 201 · 14% | ● | ◐ human-only | ● | ● → **blocked** |
| **credit note** · 97 · 7% | ● | ◐ | ○ unknown | ● → **unassessed** |

- **Rows** — recurring work types, volume-ranked (Pareto). Derived by clustering,
  then corrected by the consultant.
- **Columns** — the four phases, seeded as a default because they are known to
  work. The AI may propose splitting, renaming or adding one, but must say so
  and cite the evidence that demanded it. Deviations are never silent.
- **Cells** — a statement, a readiness class, citations, and an as-of date.

Two kinds of hole, never conflated: `unknown` is a *discovery gap* (go ask
someone) and `human-only` is a *capability gap* (that's the finding).

## Foundation vs. what the AI does

| Fixed, boring, hard to get wrong | Generated per engagement |
|---|---|
| documents → spans → verified citations | the work-type taxonomy |
| the four seeded phases | cell statements and readiness classes |
| readiness rollup (computed, never stored) | proposed phase deviations |
| the five views | open questions and who to ask |

## Data model — Postgres only, no graph database

Retrieval here is search, not traversal, and the durable data is four related
tables of modest size. Postgres gives full-text plus `pgvector` in one service,
holds view/spec payloads as JSONB, and retires the open Neo4j GPLv3 bundling
question.

```
engagement   id, client, name, created_at
document     id, engagement_id, kind, filename, text, source_date
             kind ∈ {observation, measurement, assertion}
span         id, document_id, ordinal, start, end, text          -- "s_0244"
work_type    id, engagement_id, name, ordinal,
             volume_count, volume_basis ∈ {derived, export, stated}, confidence
type_member  work_type_id, document_id                            -- correctable
phase        id, engagement_id, key, label, ordinal, deviation_reason, deviation_cite
cell         id, work_type_id, phase_id, statement, actor,
             readiness ∈ {system_backed, human_only, unknown}, as_of
branch       id, cell_id, condition, outcome, ordinal   -- decide cells only
citation     id, cell_id, branch_id, span_id, quote, verified, checked_at
person       id, engagement_id, name, role
open_question id, cell_id, person_id, question
```

- **Engagement is a hard boundary.** Evidence, types and matrix never cross it.
  Confidentiality requirement, not SaaS packaging.
- **Readiness is computed, never stored.** All cells `system_backed` →
  automatable; any `unknown` → unassessed; otherwise blocked. Never report a
  verdict it hasn't earned — the vacuous-truth trap recorded in the old
  `process-model.md` §7.
- **Conflicts are derived**, not a table: an `assertion`-backed cell disagreeing
  with an `observation`-backed one.
- **`actor` and `branch` exist to serve BPMN** — lanes need someone to own a
  task, gateways need condition → outcome pairs. Both are cited like anything
  else, and both may be absent; a diagram with a visible hole is the product
  working, not failing.

## Citation verification — the property everything rests on

Documents are pre-sliced into addressable spans at ingest. The AI cites a span id
**and** quotes the supporting text verbatim. On write, the system checks the
quote actually occurs in that span (whitespace-normalised).

- Match → `verified`
- No match → `unverified`, excluded from the readiness rollup, surfaced in the UI

Never ask the model for character offsets. It miscounts confidently, and a wrong
offset is silent corruption that looks like a good citation.

The disagreement rate between cited span and found quote is a **free, continuous
hallucination metric on every run** — this replaces the deleted gold-standard
eval.

## The six views

1. **Pareto** — work types by volume, long tail collapsed
2. **Coverage** — the matrix, blanks lit up
3. **Type detail** — four phases, statements, citations, readiness
4. **Conflicts** — assertion vs. observation disagreements
5. **Who to ask** — open questions grouped by person
6. **BPMN** — one work type per diagram (see below)

Five are tables, a bar chart and a matrix. No spec language, no renderer
compiler, no force layout, no 3D.

### BPMN — a projection, never the model

Generated from the matrix. **The matrix stays canonical; BPMN is never the
editing surface and never the storage schema.** Adopting BPMN as the model would
drag an ontology back in through the notation, and we would end up inferring
gateway types from evidence that cannot support them.

**The entire vocabulary, and it does not grow:**

| Element | Comes from |
|---|---|
| `lane` | `cell.actor` |
| `task` | a phase cell |
| `exclusiveGateway` | a `decide` cell's branches |
| `sequenceFlow` | phase ordering, branch outcomes |
| `startEvent` / `endEvent` | boundaries |

No boundary events, no message flows, no subprocesses, no compensation. If the
evidence cannot fill an element, it is left absent rather than guessed.

**One work type per diagram** — 10–15 small diagrams, never one large one. Four
phases across, lanes down, gateways only inside `decide`. Bounded by
construction: it cannot degenerate into a hairball the way an unconstrained graph
can, which is the one transferable lesson from the old project's six wasted
tasks.

Rendered with `bpmn-js`, so **we write no layout code**. Exports as BPMN XML, so
the client keeps something openable in their own tooling.

## Pipeline

1. **Ingest** — upload `.mbox`/`.eml`/`.csv`/transcripts/docs → extract text →
   chunk into spans. Connectors (IMAP/Graph API) deferred; the ingestion boundary
   stays clean so they can feed the same pipeline later.
2. **Cluster** — propose candidate work types with counts. Consultant merges,
   splits, renames; the tool recounts. This is the Pareto step and the same
   intervention the client ultimately receives.
3. **Fill** — per type, propose cell statements + citations + readiness class.
4. **Verify** — check every quote against its span.
5. **Gaps** — blanks and `human_only` cells become open questions with a
   suggested person.
6. **Export** — per-type automation spec (`spec.json` + markdown): inputs,
   sources, decision logic, actions, and what is machine-accessible.

## Stack

Fresh repo. Re-lift only what has no opinion about process modelling: the
FastAPI template skeleton, auth, Docker Compose, CI, and the `.claude/` TDD +
kanban agent workflow.

- **Backend** — FastAPI, SQLModel, Postgres + `pgvector`, Alembic
- **LLM** — `pydantic-ai`, provider-agnostic. **Update the default model**; the
  old repo pinned `anthropic:claude-opus-4-8`, which is no longer current.
- **Frontend** — React, TanStack Router/Query, shadcn/ui, Tailwind, plus
  `bpmn-js` for the BPMN view. No `three`, no `d3-force`, no `r3f-forcegraph`,
  and no hand-written layout code of any kind.
- **Tests** — pytest, Playwright. Outer-loop-first, as before.

## Explicitly not building

Entity resolution · a canonical graph · a process ontology or type registry ·
a temporal/supersede model · a graph database · a declarative view spec
language · an execution runtime (automation stops at the handoff spec) ·
**BPMN beyond the five elements**, BPMN as a data model, or BPMN as an editing
surface · a cross-type or department-wide overview diagram (the one view that
grows unbounded — revisit only if a real engagement demands it)

## Competitive context — Cloudsquid, and what it implies

[Cloudsquid](https://www.cloudsquid.io/) sells AI agents for enterprise finance
workflows: eight pre-built automations (order processing, trade deductions, cash
application, invoice matching, freight audit, …) against an ROI claim — "recover
up to 20% in hidden margins", "your systems stay, the manual work between them
goes."

They sit **downstream** of this plan. They monetise the automation outcome; this
plan monetises getting to it faster. Two things follow:

- **They did the Pareto step once, in advance, for a vertical.** Consumer-goods
  finance has a stable ten-to-fifteen types, so they ship the taxonomy instead of
  discovering it. That shortcut is real and it works — *where the taxonomy is
  stable*. It fails in Operations, Logistics, cross-departmental work and unusual
  businesses, which is where the current engagements are.
- **They still need discovery**, and say so — agents that "learn how your process
  really runs by studying files, systems and SOPs." It's a means to an end for
  them, and structurally the part they'd invest in least.

**Positioning consequence:** do not compete head-on in finance order-to-cash. Keep
the export spec **vendor-neutral** — it should hand off equally well to a
Cloudsquid-class tool, n8n, or the client's own team. The defensible position is
the layer *above* the automation vendors.

**Risk to instrument from engagement one:** record whether work types repeat
across clients within a department. If they do, discovery commoditises the same
way finance did, and the real product is a *library* of known types, not a
discovery tool — a different business, worth knowing early. Three or four
engagements should settle it. This is an observation the consultant makes; it
does **not** justify cross-engagement querying, which stays forbidden.

**Stated plainly:** they are ahead on productisation, not necessarily on
discovery. But an outcome with a number attached is a better business than a tool
that makes one consultant faster, and this plan does not yet have an answer for
that. Dogfooding is the way to find one, not a substitute for it.

## Increments

| # | Deliverable |
|---|---|
| 0 | Repo skeleton, auth, engagement workspace with hard separation |
| 1 | Ingest → text → spans. The foundation; nothing works without it. |
| 2 | Cluster → work types → human correction → Pareto view |
| 3 | Cells + citations + verification |
| 4 | Readiness rollup + coverage, conflicts, who-to-ask views |
| 5 | BPMN view (`bpmn-js` render + XML export), incl. `actor` and `branch` |
| 6 | Export automation spec |

**1–3 is the vertical slice worth dogfooding.** Stop and run it on real material
before building 4 onward.

Increment 5 is deliberately after readiness: the BPMN diagram is what you take
back to an interviewee to confirm, so it wants real cells with real holes in them
first. Building it against invented data would only prove it renders.

## Verification

- **Automated** — citation verification rate on every run; a hand-built fixture
  engagement (a few dozen emails plus one transcript) with expected work types
  and expected readiness for two of them; `pytest`, `ruff`, Playwright green.
- **Real** — run increments 1–3 against the source material from a past
  engagement whose answer is already known. The test is whether the tool
  recovers the work types and gaps that were reached manually, and how much of
  the interview round-tripping it removes. That comparison, not a metric, decides
  whether increments 4–5 are worth building.
