# Ariadne — Process Layer

An AI-native process knowledge system for companies whose processes are **not**
cleanly instrumented in an ERP/event log. Unlike classical process mining
(Celonis, SAP Signavio, ARIS), which reconstructs process graphs from clean,
timestamped system event logs, Ariadne builds process graphs from **messy,
human-generated sources**: emails, Slack/Teams threads, spreadsheets, interview
transcripts, meeting notes, tribal knowledge.

Core bet: **the graph is the source of truth. Every visualization (BPMN,
swimlane, Gantt, slide, markdown doc) is a projection generated on demand,
never hand-maintained.**

See [`CLAUDE.md`](./CLAUDE.md) for the full project brief — architecture, node/
edge schema, pipeline, implementation phases, and open questions.
[`docs/data-model.md`](./docs/data-model.md) covers the system-level shape:
which data lives where, tenancy, and identity.

## Technology stack

The repo skeleton is the Vylos FastAPI full-stack template (task 0042). The
domain core is Ariadne's own and knows nothing about any of it.

- ⚡ [**FastAPI**](https://fastapi.tiangolo.com) for the Python backend API.
  - 🧰 [SQLModel](https://sqlmodel.tiangolo.com) for SQL database interactions.
  - 🔍 [Pydantic](https://docs.pydantic.dev) for validation and settings.
  - 💾 [PostgreSQL](https://www.postgresql.org) for users, auth and app state.
- 🕸️ [**Neo4j**](https://neo4j.com) as a separate **graph store** for the
  process graph itself, with `.json` via `InMemoryGraphStore` as the
  gold-standard fixture format. Two databases, deliberately: see
  `docs/data-model.md` §1.
- 🤖 [pydantic-ai](https://ai.pydantic.dev) for LLM extraction and entity
  resolution, provider-agnostic (Anthropic, Ollama, OpenRouter, …), with
  optional [Logfire](https://logfire.pydantic.dev) tracing.
- 🔌 An **MCP server** (`ariadne mcp`) so an agent can query the graph directly.
- 🚀 [React](https://react.dev) for the frontend.
  - 🧩 Built into the backend image and served by FastAPI on the same origin as
    the API.
  - 💃 TypeScript, hooks, [Vite](https://vitejs.dev), TanStack Router + Query.
  - 🎨 [Tailwind CSS](https://tailwindcss.com) and
    [shadcn/ui](https://ui.shadcn.com) for components.
  - 🔄 An automatically generated OpenAPI client — never hand-edited.
  - 🧪 [Playwright](https://playwright.dev) for end-to-end testing.
  - 🦇 Dark mode support.
- 🐋 [Docker Compose](https://www.docker.com) for development and production.
- 🔑 JWT authentication, secure password hashing, email-based password recovery.
- 📞 [Traefik](https://traefik.io) as a reverse proxy, with automatic HTTPS.
- 🏭 CI/CD on GitHub Actions.

## Layout

| Path | What lives there |
| --- | --- |
| `backend/app/ariadne/` | The domain core — schema, extraction, resolution, query, vault, export, eval, CLI, MCP server |
| `backend/app/api/routes/` | FastAPI routes: login/users/utils plus `graph.py` |
| `backend/app/models.py` | SQLModel user models (Postgres) |
| `backend/app/alembic/versions/` | Postgres migrations |
| `backend/tests/ariadne/` | The domain suite |
| `backend/tests/fixtures/` | Phase 0 gold standard and source documents |
| `frontend/src/` | React app |
| `frontend/src/client/` | **Generated** OpenAPI client — never hand-edit |
| `scripts/` | Repo-level scripts, including the kanban board |
| `tests/` | Tests for repo-level tooling |
| `.tasks/` | Task files driving the workflow |

## Getting started

```bash
uv sync                    # Install dependencies (dev + agents groups by default)
cp .env.example .env       # Then edit: secrets, and one LLM profile
```

`.env` is untracked and holds real secrets. Before deploying anything, change
at least `SECRET_KEY`, `FIRST_SUPERUSER_PASSWORD`, `POSTGRES_PASSWORD` and
`NEO4J_PASSWORD`. Generate values with:

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

The LLM and Neo4j halves of `.env` are read as plain environment variables by
the domain core — not through pydantic-settings, because `backend/app/ariadne/`
knows nothing about the web app — so export them before running extraction or
opening a graph over Bolt:

```bash
set -a; source .env; set +a
```

| Variable | What it does |
| --- | --- |
| `GRAPH_STORE` | Where the API's process graph lives. `open_store()` picks the backend from it: a `.json` path, or a `bolt://` / `neo4j://` URI. |
| `NEO4J_URI` | The Bolt URI used by the test suite (`bolt://localhost:7687` by default). |
| `NEO4J_USER` / `NEO4J_PASSWORD` | Credentials, read by `neo4j_store.env_auth()`. Never put them in the URI. |
| `NEO4J_DATABASE` | Optional; the server's default database is used when unset. |

### The CLI, without any of the stack

The domain core runs standalone — no database, no server, no frontend. This is
the fastest way to see what Ariadne does:

```bash
GOLD=backend/tests/fixtures/returned_order/gold_tree.json

uv run ariadne validate $GOLD                       # structure + provenance → 0 violations
uv run ariadne query $GOLD find "inspection"        # fuzzy label lookup
uv run ariadne query $GOLD describe step-open-rma   # node + evidence-grounded facts
```

There is no export command: the mermaid projection was keyed to the old node
types and was deleted with them (task 0063). A tree-shaped renderer comes back
in Phase F.

[`HOW_TO_TEST.md`](./HOW_TO_TEST.md) walks the whole loop, including live
extraction against a real provider.

### The full stack

```bash
docker compose up -d       # db, neo4j, adminer, prestart, backend
```

Neo4j Browser is on <http://localhost:7474> — a real debugging surface, because
node types are Neo4j labels and edge types are relationship types.

Then <http://localhost:8000/docs> for the API, and see
[`development.md`](./development.md) for local domains, hot reload and the
frontend dev server.

## Verification

```bash
uv run pytest                       # Repo-root suite (domain core + graph API + tooling)
uv run ruff check .                 # Lint
uv run ruff format --check .        # Formatting
python scripts/kanban.py --simple   # Task board (plain text)
python scripts/kanban.py            # Task board (live TUI)
```

Narrower loops:

```bash
cd backend  && uv run pytest tests/ariadne   # Fast loop on the domain core
cd backend  && bash scripts/test.sh          # Adds the auth suite — needs Postgres
cd frontend && bun run lint && bun run build
bash scripts/generate-client.sh              # After any route signature change
```

## Development workflow

Ariadne uses an agentic TDD workflow. Every change goes through a red/green
cycle enforced by two subagents:

1. **`tdd`** — writes a failing test, implements minimal code to pass it, runs
   the tests and linter, and reports back. It never touches task frontmatter.
2. **`reviewer`** — read-only review (correctness, security, test coverage,
   YAGNI) on a lighter model in a cleared context. Returns a `VERDICT:`.

The **orchestrator** owns every status transition, so the board stays live and
one agent keeps the whole picture. Tasks are markdown files with YAML
frontmatter in [`.tasks/`](./.tasks), moving through `backlog` → `todo` →
`in-progress` → `review` → `done`. See
[`.tasks/_template.md`](./.tasks/_template.md) for the schema and
[`CLAUDE.md`](./CLAUDE.md) for the full conventions. Agent definitions live in
[`.claude/agents/`](./.claude/agents).

## Deployment

See [`deployment.md`](./deployment.md) — Docker Compose with Traefik, including
automatic HTTPS certificates.

## Requirements

- Python 3.14
- [uv](https://docs.astral.sh/uv/) for Python dependency management
- [bun](https://bun.sh/) for the frontend
- Docker + Docker Compose for the full stack

## Licensing

Ariadne's own licence is an open question (see CLAUDE.md, "Open questions").
The repo skeleton derives from the MIT-licensed
[full-stack-fastapi-template](https://github.com/fastapi/full-stack-fastapi-template);
that notice is retained in
[`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md).
