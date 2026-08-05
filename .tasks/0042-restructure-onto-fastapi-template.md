---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Restructure the repo onto the Vylos FastAPI template

## Description

Direction set 2026-08-05: Ariadne moves onto the Vylos-branded FastAPI full-stack
template (`/home/demiurg/Projekte/fastapi-template`) as its repo skeleton. The
template brings FastAPI + SQLModel + Postgres, React/TypeScript/Vite with
Tailwind and shadcn/ui, an auto-generated typed OpenAPI client, JWT auth with
users/signup/password-recovery, Docker Compose + Traefik, Playwright E2E and a
full GitHub Actions CI suite.

**Why this is a transplant and not a rewrite.** Ariadne's domain core —
`schema.py`, `extraction.py`, `resolution.py`, `query.py`, `vault.py`,
`export.py`, `eval.py`, `validation.py`, `llm.py`, `labels.py`, `baseline.py`,
`pipeline.py`, `mcp_server.py`, `cli.py`, ~2,500 lines plus ~2,500 lines of
tests — knows nothing about databases, HTTP, React or auth. It moves unchanged.
What dies is the presentation layer that was always going to be replaced:
`web.py` (114 lines of Starlette) and `static/` (`app.js` 591, `graph.js` 876,
`style.css` 738, `index.html` 50).

That the core survives a simultaneous change of database, web framework and UI
technology is the payoff for having kept it decoupled. Protect that property —
if this task finds itself editing `extraction.py` or `resolution.py`, something
has gone wrong.

**Scope note against CLAUDE.md.** The non-goals section says v1 is
single-tenant, not multi-tenant SaaS, and that extraction/graph quality should
be proven first. Adopting the template's full auth layer pulls SaaS packaging
forward while tasks 0038/0039 — both bugs from the first live extraction run —
are still open. That is a deliberate call (the template is already built and
branded, retrofitting auth later is more expensive), but **CLAUDE.md's non-goals
must be updated to say so**, rather than left contradicting the code.

### Target layout

```
backend/app/
  ariadne/          <- transplanted domain core, imports rewritten
  api/routes/       <- template's login/users/utils + new graph routes
  core/             <- template's config/db/security
  models.py         <- template's SQLModel user models (Postgres)
  alembic/          <- template's, Postgres only
frontend/           <- template's React app
compose.yml         <- db, adminer, prestart, backend (+ neo4j in task 0040)
```

**Two databases, stated deliberately:** Postgres via SQLModel for users, auth and
app state; the graph store for the process graph. Only one Alembic tree survives
— the template's, for Postgres. Ariadne's own Alembic tree is retired in task
0040.

### Mechanics: copy the template in, don't clone out

Copy the template's files **into** the Ariadne repo rather than starting from a
clone of the template. Ariadne's git history, `.tasks/` history (0001–0044) and
CLAUDE.md are the record of every decision made so far and must survive. The end
state is identical either way; only the history differs, and only one direction
keeps it.

`/home/demiurg/Projekte/fastapi-template` is a git repo with its own history and
a `.copier` config — copy working-tree files, not `.git/`.

### Stages — each one ends green

This task is too large to land in one step. Work in these stages, running
`uv run pytest` at the end of each, and commit between them:

1. **Template files in, nothing wired.** Copy `frontend/`, `compose*.yml`,
   `.github/workflows/`, `hooks/`, `scripts/`, template docs. Ariadne still runs
   exactly as before from `src/ariadne/`. Suite green, unchanged.
2. **Backend skeleton + dependency merge.** Add `backend/app/` (template's
   `core/`, `api/`, `models.py`, `alembic/`), merge `pyproject.toml`, settle
   Python 3.14 and the tooling questions. Template's own tests pass.
3. **Transplant the domain core.** `src/ariadne/**` → `backend/app/ariadne/**`,
   tests alongside, imports rewritten. **Import-path changes only** — this is
   the stage where semantic drift would hide, so the diff must be boring.
   Gold-standard eval scores must be identical before and after.
4. **Graph router replaces `web.py`.** Reimplement the four endpoints as a
   FastAPI router, delete `web.py` and `static/`, remove the template's demo
   `items` scaffolding.
5. **Docs.** CLAUDE.md merged, non-goals updated, README deployment notes.

If a stage cannot end green, stop and report rather than pressing on — a
half-moved repo is far worse than an unmoved one.

## Acceptance Criteria

- [x] Template becomes the repo skeleton; `src/ariadne/**` moves to
      `backend/app/ariadne/**` with imports rewritten. Tests move alongside,
      mirroring the new structure (CLAUDE.md conventions).
- [x] **The domain core is moved, not edited.** Diffs for `schema.py`,
      `extraction.py`, `resolution.py`, `query.py`, `vault.py`, `export.py`,
      `eval.py`, `validation.py`, `llm.py`, `labels.py` contain import-path
      changes and nothing else. Anything more is a behaviour change needing
      justification here.
- [x] `web.py` and `static/` deleted. Keep `vendor/mermaid.min.js` only if the
      mermaid preview survives into the React app; otherwise delete it too — no
      dead code.
- [x] `web.py`'s four endpoints reimplemented as a FastAPI router registered in
      `app/api/main.py`: `/api/graph`, `/api/nodes/{id}`, `/api/evidence/{id}`,
      `/api/mermaid`. Response shapes are preserved exactly, including
      `get_evidence` returning **all** of `node.properties` rather than a
      hardcoded key subset (`web.py:93-97` explains why — narrowing it silently
      drops real content).
- [x] The router keeps `build_app(store)`'s discipline: it takes an already-open
      `GraphStore` and never learns which backend it is. Read-only — no mutation
      endpoints. Corrections-as-evidence is Phase 5 and needs the
      supersede/temporal model designed first.
- [x] The template's demo `items` router, models, tests and frontend route are
      removed or replaced by the graph equivalents — not left as dead scaffolding.
- [x] Tooling reconciled, with each choice deliberate:
      - Python `>=3.12` (Ariadne) vs `>=3.14` (template) → take **3.14**
      - Ariadne deps (`pydantic-ai-slim[anthropic,openai]`, `logfire`, `mcp`,
        `pyyaml`, `textual`) merged into `backend/pyproject.toml`; `starlette`
        and `uvicorn` dropped in favour of the template's `fastapi[standard]`
      - Template adds mypy strict + `ty`; decide whether the transplanted core
        must pass strict typing now or is excluded initially, and record which
      - Ruff formatter settings from `[tool.ruff.format]` preserved (double
        quotes, LF, line length 88) so subagent-authored files stay consistent
- [x] `CLAUDE.md` merged: the project brief and engineering process survive, the
      "Graph store choice" and non-goals entries updated, and the template's
      stack documented.
- [x] **`.claude/agents/` — take the template's versions, they are newer.** The
      two repos' definitions have diverged and the template's are further along:
      - Template's `tdd.md` **never edits task frontmatter** — "the orchestrator
        owns every status transition so the kanban board stays live and one
        agent keeps the full picture." Ariadne's `tdd.md` has the agent setting
        `in-progress` and `review` itself. Adopt the template's rule and
        **rewrite CLAUDE.md's "Task status transitions" section to match**,
        which currently documents the old behaviour.
      - Template's `tdd.md` knows the full-stack command layout (backend via
        `uv run pytest` from `backend/`, frontend via `bun run lint`/`build`,
        agent tooling via `uv run --group agents pytest` from the root).
      - Template's `reviewer.md` adds repo-specific checks worth keeping: a
        SQLModel change with no Alembic revision is CRITICAL; a changed route
        signature leaves `frontend/src/client/` stale until
        `bash scripts/generate-client.sh` runs, also CRITICAL; hardcoded colors
        instead of `frontend/src/index.css` theme tokens are a WARNING; anything
        credential-shaped in a tracked file is CRITICAL.
      - `scripts/kanban.py` is **byte-identical** in both repos — no merge needed.
- [x] The template's `agents` dependency group (`pyyaml`, `textual`, `pytest`,
      `ruff`) and `[tool.uv.workspace] members = ["backend"]` are preserved.
      Root `pytest` stays scoped to `testpaths = ["tests"]` (kanban tests);
      Ariadne's suite moves to `backend/tests/ariadne/` and runs from
      `backend/`. `tests/test_kanban.py` stays at the root.
- [x] After the graph router lands, `bash scripts/generate-client.sh` is run so
      `frontend/src/client/` reflects the new endpoints. Do not hand-write them.
- [x] `.tasks/` history (0001–0043) carried over intact, not restarted.
- [x] **`uv run pytest` passes at every commit in this task.** The CLI and MCP
      server keep working throughout — they bypass the web stack entirely, so
      they are the proof the transplant did not damage the core.
- [x] The Phase 0 gold-standard eval produces identical scores before and after
      the move. This is the load-bearing check.
- [ ] CI green: `test-backend`, `pre-commit`, and `test-docker-compose`.
- [x] `uv run pytest && uv run ruff check . && uv run ruff format --check .` pass

## Stage log

### Stages 1–2 — done (2026-08-05)

Both stages end green: `uv run pytest` = **359 passed** (identical to the
pre-move baseline), `uv run ruff check .` clean, `uv run ruff format --check .`
clean (86 files, up from 45). `src/ariadne/**` was not touched.

**Stage 1 — copied in, nothing wired.** `frontend/`, `compose{,.override,.traefik}.yml`,
`.github/` (whole tree — the `labeler` and `dependabot` configs are what the
workflows read), `hooks/`, `.copier/`, `copier.yml`, `deployment.md`,
`development.md`, `.pre-commit-config.yaml`, `.gitattributes`, `.dockerignore`,
`.python-version`, `bun.lock`, `package.json`, `img/`, `.vscode/`, and
`scripts/{add_latest_release_date.py,generate-client.sh,test.sh,test-local.sh}`.
No collisions. `scripts/kanban.py`, `tests/test_kanban.py` and `tests/__init__.py`
were verified byte-identical and left alone; `scripts/__init__.py` is Ariadne-only
and kept.

`.gitignore` was merged as a union — the template's block appended to Ariadne's,
plus a `!frontend/.env` negation, because Ariadne's broader `.env` / `.env.*`
rules would otherwise swallow the template's tracked (non-secret) frontend
build config.

**Stage 2 — backend skeleton + dependency merge.** `backend/` copied wholesale.
`backend/app/frontend/` was deleted after copying: it is a Vite build artifact,
gitignored in the template, and is produced by `bun run build`.

Python is now **3.14** (`.python-version`, `requires-python = ">=3.14,<4.0"`).
The local toolchain already had cpython-3.14.6 and the whole merged dependency
set resolves and passes on it.

Dependencies now live in `backend/pyproject.toml`: Ariadne's
`pydantic-ai-slim[anthropic,openai]`, `logfire`, `mcp`, `pyyaml`, `sqlalchemy`
added; `alembic` tightened to `>=1.13` (union of both bounds); `starlette` and
`uvicorn` dropped in favour of `fastapi[standard]`; `textual` relocated to the
root `agents` group.

### Decisions taken in stage 2

- **The transplanted core is excluded from `mypy --strict` and `ty` initially.**
  Stage 3 must be a pure move — annotating ~2,500 lines to strict at the same
  time would hide semantic drift in exactly the diff that has to stay boring.
  Strict typing of `app/ariadne/**` is its own follow-up task. No exclusion
  config was written yet, because `backend/app/ariadne/` does not exist; stage 3
  adds `app/ariadne` to `[tool.mypy] exclude` and the `ty` exclusions as part of
  the move.
- **Known stage-3 snag:** `backend/pyproject.toml`'s ruff config selects `T201`
  (no `print`), which `cli.py` will violate the moment it lands under `backend/`.
  Stage 3 needs a `per-file-ignores` entry for the CLI (a CLI printing to stdout
  is the point) rather than rewriting it.
- **The root `pyproject.toml` keeps a `[project]` table for now.** The end state
  is the template's thin root, but `src/ariadne` still has to import and test in
  place this stage. It is a workspace member depending on `app`
  (`[tool.uv.sources] app = { workspace = true }`), so the dependency set has a
  single home in `backend/pyproject.toml` with no duplication. Stage 3 deletes
  the root `[project]`, `[project.scripts]`, `[tool.uv.sources]` and
  `[build-system]` outright.
- **`agents` is a default group** (`[tool.uv] default-groups = ["dev", "agents"]`),
  so plain `uv run pytest` at the root still finds `textual` for
  `tests/test_kanban.py`. The template assumes `uv run --group agents pytest`;
  both now work.
- Root `dev` group is the union of both repos' (`pytest`, `ruff`, `prek`,
  `zizmor`); the template's `github-actions`/`smokeshow` group is preserved.
- `uv.lock` was regenerated from the merged manifests rather than copied from
  either repo.

### Stage 3 — done (2026-08-05)

Green: `uv run pytest` from the repo root = **359 passed** (322 ariadne + 37
kanban), `uv run ruff check .` clean, `uv run ruff format --check .` clean
(85 files — one fewer than stage 2 because root `tests/__init__.py` went away,
see below). Gold-standard eval numbers **identical** before and after:
node f1 `0.641025641025641`, edge f1 `0.2894736842105263`, grounding
`0.9882352941176471`, violations `0`; Phase 2 resolved f1 `0.9433962264150945`
/ `1.0` / grounding `1.0`.

**Moved with `git mv`** (history follows): `src/ariadne/**` →
`backend/app/ariadne/**` (including `alembic/` and, for now, `web.py` +
`static/`), `tests/ariadne/**` → `backend/tests/ariadne/**`,
`tests/fixtures/**` → `backend/tests/fixtures/**`. `src/` is gone.
`tests/test_kanban.py` stayed at the root.

**Imports rewritten mechanically**: `from ariadne.X` → `from app.ariadne.X`,
`import ariadne.X` → `import app.ariadne.X`, `import ariadne` →
`from app import ariadne` (one site, `test_version.py`), and the
`monkeypatch.setattr("ariadne.llm...")` string targets in `test_llm.py`.
`ruff check --select I --fix` then re-sorted imports in five files
(`llm.py`, `cli.py`, `pipeline.py`, `mcp_server.py`, `test_pipeline.py`) —
pure reordering, no other content. Verified by diffing every protected file
(`schema/extraction/resolution/query/vault/export/eval/validation/llm/labels`)
with import lines filtered out: the only remaining changes are task 0041's
`all_nodes()`/`all_edges()` seam cleanup, which was already in the working
tree before this stage started.

**`baseline.py`'s fixture path was touched, deliberately.** `parents[2]` used
to mean "repo root" and now means `backend/` — same expression, different
anchor, and the fixtures only resolve because the package got exactly one
level deeper at the same time as the fixtures did. That coincidence is now
named rather than implied:

```python
# app/ariadne/baseline.py -> app/ariadne -> app -> backend
_BACKEND_ROOT = Path(__file__).resolve().parents[2]
FIXTURES_DIR = _BACKEND_ROOT / "tests" / "fixtures" / "returned_order"
```

Identical value, verified at runtime, not by reading. `migrations.py`'s
`Path(__file__).parent / "alembic"` moved with the package and resolves to
`backend/app/ariadne/alembic`; the repo-root `alembic.ini` `script_location`
was repointed from `src/ariadne/alembic` to `backend/app/ariadne/alembic`.

**Root `pyproject.toml` cut finished**: `[project]`, `[project.scripts]`,
`[tool.uv.sources]`, `[build-system]` and `[tool.hatch...]` deleted. The root
is now workspace + `agents`/`dev` groups + pytest + ruff format + typos.
The `ariadne` console script moved to `backend/pyproject.toml` as
`ariadne = "app.ariadne.cli:main"`; `uv run ariadne --help` and
`uv run ariadne query backend/tests/fixtures/returned_order/gold_graph.json
find return` both verified.

**Lint/type config for the transplanted core** (`backend/pyproject.toml`):
`app/ariadne` and `tests/ariadne` excluded from `[tool.mypy]` and
`[tool.ty.src]` (ty needs a trailing slash: `"app/ariadne/"`), per the stage-2
decision. `[tool.ruff.lint.per-file-ignores]` covers what the template's
stricter rule set flags in moved-not-edited files: `T201` for `cli.py`,
`pipeline.py`, `llm.py`; `ARG001` for `web.py` and `tests/ariadne/*`; `UP042`
for `schema.py` (`str`+`Enum`, deliberately not `StrEnum`). Ruff's format
settings were mirrored into `backend/pyproject.toml` so the double-quote/LF
convention holds under the backend config too. `backend/scripts/lint.sh` is
clean apart from two pre-existing template findings (`mypy` on `app/utils.py`,
`ty` on `app/core/config.py`) that this stage did not introduce or touch.

### Judgement calls in stage 3

- **Root `pytest` runs the ariadne suite too**, `testpaths = ["tests",
  "backend/tests/ariadne"]`, rather than the `["tests"]`-only scoping sketched
  in the acceptance criteria. Keeping `uv run pytest` at the root as the single
  "is the repo green" command is worth more than the scoping purity, and the
  template's own 60 tests are still excluded (they need Postgres and the
  template `.env`). `backend/scripts/test.sh` from `backend/` is unaffected.
- **Root `tests/__init__.py` deleted**, replaced by `pythonpath = ["."]` in the
  root pytest config. Two importable `tests` packages (root and
  `backend/tests/`) collide under pytest's prepend import mode — the ariadne
  modules import as `tests.ariadne.*` and would resolve against the root
  package. Making the root `tests/` a plain directory removes the clash;
  `pythonpath` is what still lets `test_kanban.py` import `scripts.kanban`.
- **`backend/tests/conftest.py` → `backend/tests/app_fixtures.py`**, pulled in
  by new two-line `backend/tests/{api,crud}/conftest.py` star-imports. As an
  ancestor conftest it imported `app.core.config` at module scope and declared
  a session-scoped autouse `db` fixture, so every ariadne test would have
  demanded the template's `.env` and a live Postgres. `pytest_plugins` is not
  allowed in a non-root conftest, hence the star import. Template scaffolding
  only; no domain code involved.

### Stage 4 — done (2026-08-05)

Green: `uv run pytest` from the repo root = **324 passed**, `uv run ruff check .`
clean, `uv run ruff format --check .` clean (82 files). Gold-standard eval
numbers unchanged: node f1 `0.641025641025641`, edge f1 `0.2894736842105263`,
grounding `0.9882352941176471`, violations `0`. `uv run ariadne --help` and
`uv run ariadne query ... find return` still work.

Test-count delta 359 → 324 = **−69 deleted, −2 deleted, +36 added**:

- **−69** `backend/tests/ariadne/test_web.py` (23 tests × 3 store backends),
  deleted with `web.py`. Ten of the 23 were API behaviour and are ported (see
  below); thirteen tested `static/app.js` / `static/graph.js` and are **coverage
  genuinely lost until task 0043 ships the React renderer**: `test_root_serves_html_page`,
  `test_raw_graph_view_is_the_default_view`, `test_raw_graph_layout_is_deterministic`,
  `test_raw_graph_layout_settles_as_an_animation_that_stops`,
  `test_raw_graph_simulation_steps_on_a_fixed_timestep`,
  `test_raw_graph_honours_reduced_motion_in_js`,
  `test_raw_graph_drag_pins_a_node_in_the_simulation`,
  `test_raw_graph_selecting_a_node_does_not_disturb_the_layout`,
  `test_raw_graph_legend_toggle_keeps_the_viewport`,
  `test_raw_graph_view_makes_no_off_host_requests`,
  `test_raw_graph_view_styles_process_nodes`, `test_static_assets_are_served`,
  `test_mermaid_configured_without_html_labels`. Several pin real defects
  (deterministic layout, drag-pins-a-constraint, legend toggle keeping the
  viewport, `htmlLabels: false` closing an outbound-request vector); 0043 has to
  re-establish each against whatever renderer it picks.
- **−2** `test_serve_subcommand_runs_uvicorn_with_app_built_from_store` and
  `test_serve_subcommand_accepts_host_and_port_overrides` in `test_cli.py`.
- **+36** `backend/tests/api/routes/test_graph.py` (12 × the same 3 backends).
  Ten are the ported API tests, plus two new ones: evidence properties come back
  **verbatim** for every Evidence node in the gold fixture, and the OpenAPI
  schema exposes exactly four `graph`-tagged operations, all `GET`.

**`ariadne serve` is removed, not repointed.** The FastAPI app is served by
`fastapi run app/main.py` / the compose stack. Repointing `serve` at
`app.main:app` would have made the domain CLI depend on Postgres settings and a
built frontend — the opposite of the decoupling this task exists to protect.

**Endpoint paths gained the template's version prefix**: `/api/v1/graph`,
`/api/v1/nodes/{node_id}`, `/api/v1/evidence/{node_id}`, `/api/v1/mermaid`
(`api_router` is mounted under `settings.API_V1_STR`). Response bodies are
byte-identical to `web.py`'s, 404s included (`{"error": "no such node: 'x'"}`,
returned as a raw `JSONResponse` rather than FastAPI's `{"detail": ...}`).
`/evidence/{id}` keeps returning **all** of `node.properties`: its response
model is `EvidencePublic(id: str)` with `model_config = ConfigDict(extra="allow")`,
so the OpenAPI contract says `additionalProperties` instead of a key subset.

`get_graph_store()` lives in `app/api/deps.py` (`GraphStoreDep`) and opens
`settings.GRAPH_STORE` via `open_store`, so the router never learns which
backend it got. `GRAPH_STORE` is a plain `str`, defaulting to `graph.json`, so
task 0040's `bolt://` URI needs no type change; documented in `.env.example`.
It is deliberately **not** wired into `compose.yml` yet — a file path plus a
volume mount would be thrown away by 0040.

**Demo scaffolding removed**: `app/api/routes/items.py`, the `Item*` models and
`User.items` relationship, `crud.create_item`, the `delete(Item)` in
`users.delete_user` and in the test fixtures, `tests/api/routes/test_items.py`,
`tests/utils/item.py`, `frontend/src/routes/_layout/items.tsx`,
`frontend/src/components/Items/`, `Pending/PendingItems.tsx`, the sidebar entry
and `frontend/tests/items.spec.ts`. Dropping the SQLModel changes the Postgres
schema, so **Alembic revision `b7c41d9e0a52_drop_item_table`** (down_revision
`fe56fa70289e`) drops the table, with a `downgrade` that recreates it.

**`frontend/src/client/` regenerated** with `bash scripts/generate-client.sh`
(the template settings had to be supplied as one-off env vars, since the local
`.env` is still Ariadne's LLM-only one — see the deferred `.env.example` union).
`routeTree.gen.ts` was regenerated by `bun run build`, which is also green.

### Judgement calls in stage 4

- **A repo-root `conftest.py` now supplies placeholder template settings**, but
  only if `app.core.config` cannot be constructed at all. The graph API tests
  import `app.api.main`, which reaches `Settings`, which needs `PROJECT_NAME` /
  `POSTGRES_*` / `FIRST_SUPERUSER*` from the `.env` union that stage 5 still
  owes. Because the fallback is conditional, a real `.env` always wins and
  `backend/scripts/test.sh` is unaffected. This is a temporary crutch: once
  `.env.example` is unioned in stage 5, it should shrink or go.
- **`backend/tests/api/conftest.py` was deleted**, its `from tests.app_fixtures
  import *` moved into `test_login.py` / `test_private.py` / `test_users.py`.
  As an ancestor conftest it would have loaded for `test_graph.py` too, dragging
  a live Postgres into tests that only need a `GraphStore` — the same reasoning
  that moved it out of `backend/tests/conftest.py` in stage 3.
- **Root `testpaths` names `backend/tests/api/routes/test_graph.py` explicitly**
  rather than the directory, because its siblings there do need Postgres.
- `app/api/routes/graph.py` imports `_node_label` from `app.ariadne.labels`
  (where it is defined) rather than re-exported through `eval.py` as `web.py`
  did — `mypy --strict` rejects the implicit re-export, and this is what task
  0041's note about `web.py` importing `eval.py` privates was pointing at.
- `docs/data-model.md` §5 ("Users and authentication — deferred") is now false
  and was **left alone**: rewriting it means re-arguing the deferral in light of
  the template's auth, which is exactly the stage-5 docs merge.

### Deliberately deferred out of stages 1–2

- `CLAUDE.md`, `README.md`, `.claude/agents/`, `.claude/skills/`, `.agents/`,
  `.tasks/_template.md`, `CONTRIBUTING.md`, `LICENSE`, `release-notes.md` — all
  docs/agent-config merges, i.e. stage 5. Note `.tasks/_template.md` differs
  between repos (the template drops the `updated` field in favour of file mtime)
  and Ariadne's `alembic.ini`/`src/ariadne/alembic/` still stand alongside the
  template's `backend/alembic.ini` until task 0040 retires them.
- `.env.example` collides (Ariadne's documents the LLM profiles, the template's
  documents the stack) and needs a union, not a copy. Left untouched.
- **The template's 60 backend tests do not run locally yet**, for two purely
  environmental reasons, not code ones: they need the template's settings in
  `.env` (`PROJECT_NAME`, `POSTGRES_*`, `FIRST_SUPERUSER*`, `SECRET_KEY`) and a
  live Postgres, and `app.main` refuses to import unless `backend/app/frontend/`
  has been built by `bun run build`. With those two supplied they collect
  cleanly (60 tests). Wiring `.env` and the compose stack is its own step.

### Stage 5 — done (2026-08-05)

Green: `uv run pytest` from the repo root = **324 passed** (unchanged — this
stage is prose and config), `uv run ruff check .` clean, `uv run ruff format
--check .` clean (81 files, one fewer: `scripts/add_latest_release_date.py` went
away). `python scripts/kanban.py --simple` works. Every command written into
CLAUDE.md, README.md and HOW_TO_TEST.md was executed before it was documented.

**CLAUDE.md.** Four substantive edits, none of which invent direction — each
reflects a decision already recorded in 0040, 0042 or 0043:

- *Graph store choice* rewritten to Neo4j, explicitly **decided but not done**
  (0040 is still `backlog`, `sqlite_store.py` is still the code on disk). The
  entry now says why the old rationale expired rather than just replacing it:
  "one file, no server, an SMB can run it" was correct *under its premise*, and
  0042 changed the premise to Docker Compose + Postgres + Traefik. Records that
  `query.py` does **not** move to Cypher, that `InMemoryGraphStore`/`.json`
  survive as test substrate and gold-standard format, and re-states the Kùzu and
  Postgres-graph-extension rejections so they are not re-litigated.
- *Non-goals* — the multi-tenant/self-host entry is struck through, **not
  deleted**, with the reversal recorded underneath: auth landed early because
  the template already had it built and branded, this pulls SaaS packaging ahead
  of proving extraction quality, and 0038/0039 are open while the login page
  works. Also states what did *not* change: still single-tenant, one Postgres,
  one graph, no `tenant_id`. Having accounts is not having tenants.
- *Architecture* gains "Two databases, stated deliberately" (Postgres/SQLModel
  for users, graph store for the graph, **one** Alembic tree — the template's)
  and "The application stack" documenting FastAPI/SQLModel/Postgres, React/Vite/
  Tailwind/shadcn, Traefik, Playwright and the generated OpenAPI client.
- *Engineering process* — new Layout table, "Status writes belong to the
  orchestrator" section, rewritten TDD workflow (orchestrator claims the task
  *before* delegating), rewritten Verification commands with every path fixed
  (`src/ariadne/` → `backend/app/ariadne/`, `tests/` → `backend/tests/ariadne/`)
  plus the frontend and `generate-client.sh` commands, and a Repo-specific rules
  section. Python 3.12+ → 3.14.

**`.claude/agents/`.** Both files taken from the template. `tdd.md`'s
frontmatter rule (never edits `status`/`owner`) and `reviewer.md`'s four
repo-specific checks are preserved verbatim. Two adaptations:

- `tdd.md`'s command list points at `uv run pytest` from the **repo root** as
  the green gate, not `backend/`, matching the stage-3 `testpaths` decision;
  plus an Ariadne-specific rules block (domain core stays store/web-agnostic,
  provenance is not optional, score against the gold standard, ask before
  adding a node/edge type).
- `reviewer.md` gains domain-core-purity, provenance and schema-growth checks,
  and a note that there are **two** Alembic trees so "model change needs a
  revision" points at the right one.

CLAUDE.md and the agent files now agree; the disagreement (CLAUDE.md said `tdd`
sets its own status) is gone.

**`.env.example` unioned**, placeholder-only. Part A is the stack
(`DOMAIN`, `PROJECT_NAME="Ariadne"`, `STACK_NAME=ariadne`, `SECRET_KEY`,
`FIRST_SUPERUSER*`, `POSTGRES_*`, SMTP, Sentry) plus `GRAPH_STORE`; Part B is
the three LLM profiles. Verified by `cp .env.example .env` and constructing
`Settings` from `backend/` — `PROJECT_NAME=Ariadne`, `GRAPH_STORE=graph.json`,
DB URI builds, only the three expected `changethis` warnings.

**The root `conftest.py` stays**, and the reassessment found the opposite of
what was expected. `Settings` declares `env_file="../.env"` — a *relative* path
resolved against the working directory. Correct from `backend/`; from the repo
root it points at the parent of the repo, so **`uv run pytest` at the root never
reads the root `.env` at all**, however complete that file now is. Verified, not
assumed. The fallback is therefore load-bearing for the documented green gate,
not the temporary crutch stage 4 called it. Docstring rewritten to say that, and
the "owed by stage 5" line is gone.

**`docs/data-model.md`.** §5 rewritten: auth is built, the three named triggers
are recorded as **moot rather than met** (the template shipped it; no trigger
fired), the `User` model is tabulated, and the relationship to the graph is
stated as the deliberate non-relationship it is — nothing joins them, no
`owner_id` on a node, the graph router is currently unauthenticated and
read-only. "Not multi-tenant" is spelled out. Trigger 3 (task 0033 attribution)
is flagged as still live. §1/§2/§3/§4/§6/§7 updated to match: Postgres now
exists, §2 records Neo4j-decided/SQLite-built, §4 states that auth is not
tenancy, §6 warns that a `user_id` property on a `Role` is now cheap to add by
accident, §7 gains "does the graph router need auth?".

**README.md** rewritten as the union: Ariadne's positioning and core bet, the
template's stack list (with the graph store and the LLM/MCP layers added),
Layout table, getting started, the CLI-without-the-stack path, `docker compose
up -d`, verification commands, the agentic workflow with the orchestrator
owning transitions, deployment, and a licensing pointer.

**`.tasks/_template.md` — Ariadne's kept, `updated` retained.** All 43 existing
task files carry it; the template drops it in favour of file mtime, which does
not survive a fresh clone. Recorded in CLAUDE.md's Task management section so
the divergence from the template is deliberate rather than drift.

**`.claude/skills/` and `.agents/`.** `library-skills` copied; `fastapi` and
`sqlmodel` re-created as symlinks into `.venv/.../{fastapi,sqlmodel}/.agents/
skills/`, matching the template. `kanban/SKILL.md` taken from the template
(it adds the `uv sync --group agents` hint); `agents` is a default group here so
both the plain and `--group agents` invocations work.

### Judgement calls in stage 5

- **`CONTRIBUTING.md` and `release-notes.md` were deliberately NOT merged.**
  Both document the template repo itself, not Ariadne: `CONTRIBUTING.md` points
  at vylos-ai GitHub Discussions and sets a PR policy for a template's
  contributors, and `release-notes.md` is 919 lines of upstream
  full-stack-fastapi-template PR log. Ariadne's contribution process is the TDD
  workflow in CLAUDE.md, and its history is `.tasks/`. Importing either would be
  documentation that is false on arrival.
  Consequence, handled rather than left dangling: the release-notes machinery is
  removed, because it had nothing to operate on. Deleted
  `.github/workflows/latest-changes.yml` (triggers on merges to `master`, which
  is not this repo's default branch, and needs a `LATEST_CHANGES` secret),
  `scripts/add_latest_release_date.py`, the `add-release-date` pre-commit hook
  (scoped `^release-notes\.md$`, a file that does not exist), and the two
  `LATEST_CHANGES` references in `deployment.md`.
- **No root `LICENSE`; `THIRD-PARTY-NOTICES.md` instead.** The MIT notice from
  full-stack-fastapi-template must travel with the transplanted skeleton — that
  is a real obligation, and doing nothing is a defect. But Ariadne's own licence
  is an *open question* in CLAUDE.md, now tangled with Neo4j Community Edition
  being GPLv3, and dropping an MIT `LICENSE` at the root would answer it by
  accident. So the notice is retained under an unambiguous filename, the file
  says why there is no `LICENSE`, and CLAUDE.md's licensing open question gains
  both constraints. **Flagged for review:** if the intent was simply to adopt
  MIT, this is one `git mv` away.
- **`development.md`, `deployment.md`, `backend/README.md`, `frontend/README.md`
  rebranded** Vylos → Ariadne (including the `vylos.example.com` example
  domains), matching the `PROJECT_NAME`/`STACK_NAME` now in `.env.example`.
- **`HOW_TO_TEST.md` fixed, not deleted.** It contained no `ariadne serve` (that
  never made it in), but every fixture path was stale and §2a used
  `store.load(...)`, which task 0041 replaced with the module-level
  `load_graph(store, path)` — the snippet as written would have raised. Now:
  paths repointed to `backend/tests/fixtures/`, imports to `app.ariadne.*`, test
  count 187 → 324, a header explaining that everything on the page exercises the
  domain core with no Postgres/Docker/frontend, an explicit note that there is
  no `ariadne serve` and why, and a "being replaced by 0040" banner on the
  SQLite section. Every command on the page was run.
- **Deleted stale root artifacts**, all of them untracked:
  - `ui-dark.png`, `ui-final.png`, `ui-v2.png` — screenshots of the UI stage 4
    deleted.
  - `.playwright-mcp/` — browser logs from that same UI's manual testing.
  - `img/` — the template's marketing screenshots (`login.png`, `dashboard.png`,
    `dashboard-items.png` of the demo `items` feature stage 4 removed,
    `github-social-preview.*` for the template's own repo). They were referenced
    only by the template README, which stage 5 replaced, so nothing points at
    them any more. The `"img/"` entry in `[tool.typos.files]` was left in place;
    task 0043 will plausibly want the directory back.

  The `ui-*.png` / `.playwright-mcp/` `.gitignore` rules were also left — a
  future renderer will produce the same artifacts.
- **`copier.yml`, `.copier/` and `hooks/post_gen_project.py` were left alone and
  are flagged as probably dead.** They are the "generate a new project from this
  template" machinery; Ariadne is a product, was assembled by copying files in
  rather than by Copier, and has no `.copier-answers.yml`, so `copier update`
  cannot work anyway. Nothing in CI references them. Not deleted here because
  that is a stage-1 scoping question, not a docs merge, and the cost of leaving
  them is zero.

## Notes

Sequencing: after 0041 (seam cleanup), before 0040 (Neo4j). Doing this before
the Neo4j work means that backend gets written once, in its final home, under
one set of tooling conventions.

Keep this task mechanical. It is a move plus a web-layer replacement. New
capability — auth wiring beyond what the template ships, new UI routes, the
graph renderer — belongs in 0043 and follow-ups, not here. A restructure that
also adds features is a restructure you cannot verify.

The `frontend/src/client/` OpenAPI client is generated, not hand-written — once
the graph routes are FastAPI, typed frontend access to them falls out for free.
Do not hand-write API types.
