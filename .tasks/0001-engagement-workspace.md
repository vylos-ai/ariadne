---
status: todo
priority: high
owner:
created: 2026-08-24
---

# Engagement workspace with hard separation

## Description

Increment 0. Replace the template's `Item` demo CRUD with `Engagement`, the
top-level container every other object hangs off.

An engagement is one client, one department, one discovery effort. **It is a hard
boundary**: evidence, work types and matrix cells never cross it. This is a
confidentiality requirement for consulting work, not SaaS packaging — see
`docs/plan.md`. Building it now is deliberate; retrofitting isolation later is
how leaks happen.

## Acceptance Criteria

- [ ] `Engagement` SQLModel exists with `id`, `client`, `name`, `created_at`,
      `owner_id`, and an Alembic revision in `backend/app/alembic/versions/`
      creates it.
- [ ] Routes support create, list, read and delete, all scoped to the
      authenticated user.
- [ ] **A user requesting another user's engagement gets 404, not 403** — the
      response must not reveal that the id exists. Covered by a test that creates
      an engagement as user A and requests it as user B.
- [ ] Deleting an engagement cascades to everything owned by it (nothing yet, but
      the cascade is declared now so later tables inherit it).
- [ ] The `Item` model, its routes, CRUD, tests, frontend components and
      Playwright specs are **deleted**, not left unused. `grep -ri item` over
      `backend/app` and `frontend/src` returns no demo-CRUD hits.
- [ ] `frontend/src/client/` regenerated via `bash scripts/generate-client.sh`,
      not hand-edited.
- [ ] Frontend has an engagements list and a create form, replacing the items
      route in the sidebar; a Playwright spec covers create-then-see-it-listed.
- [ ] `uv run pytest && uv run ruff check . && uv run ruff format --check .` pass.

## Notes
