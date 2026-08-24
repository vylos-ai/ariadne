# Ariadne

**AI-assisted process discovery for forward-deployed automation work.**

A consultant arrives at a company with a pile of unstructured evidence — emails,
interview transcripts, tickets, shadowing notes, stale process docs — and needs
to answer three questions fast:

1. What work actually recurs here?
2. How is each kind handled?
3. Which of it can be automated today?

Ariadne turns that evidence into an **evidenced matrix of work types × phases**.
Every cell is traceable to a verified quote. Every blank is a specific question
for a specific person. A completed row is already the spec for an automation.

|  | classify | gather | decide | execute |
|---|---|---|---|---|
| **invoice query** · 412 · 28% | ● | ● | ● | ● → **automatable** |
| **PO change** · 201 · 14% | ● | ◐ human-only | ● | ● → **blocked** |
| **credit note** · 97 · 7% | ● | ◐ | ○ unknown | ● → **unassessed** |

## Why

The bottleneck in a real automation engagement is not building the automations —
that part is fast. It is **discovery**: knowledge scattered across people,
interviewed serially, partial accounts held in one head, and no signal for when
you are done. Ariadne automates that first leg.

The structure is not discovered per client, because it is already known:
recurring work types ranked by volume (human-run systems always produce a Pareto
distribution), each filled in against a small fixed set of phases.

## Principles

- **Provenance or nothing.** A cell cites a span id *and* quotes the text; the
  system verifies the quote really occurs there. Unverified claims are excluded
  from every verdict.
- **Never report a verdict you have not earned.** An unexplored work type reads
  as `unassessed`, never as ready to automate.
- **Two kinds of hole, never conflated.** `unknown` is a discovery gap — go ask
  someone. `human_only` is a capability gap — that is the finding.
- **Diagrams are projections.** BPMN is generated from the matrix with a
  five-element vocabulary that does not grow, and is never the editing surface.

## Documentation

- [`docs/plan.md`](./docs/plan.md) — authoritative design document
- [`CLAUDE.md`](./CLAUDE.md) — project brief and engineering process
- [`development.md`](./development.md) / [`deployment.md`](./deployment.md) —
  stack guides inherited from the template

## Stack

FastAPI · SQLModel · PostgreSQL (+ `pgvector`) · Alembic · pydantic-ai ·
React · TypeScript · TanStack Router/Query · Tailwind · shadcn/ui · `bpmn-js` ·
Docker Compose · pytest · Playwright

Built on the [Vylos FastAPI full-stack template](./THIRD-PARTY-NOTICES.md).

## Quick start

```bash
uv sync
uv run pytest                  # repo-root green gate
python scripts/kanban.py       # task board
```
