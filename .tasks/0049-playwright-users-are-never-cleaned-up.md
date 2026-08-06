---
status: done
priority: medium
owner:
created: 2026-08-06
updated: 2026-08-06
---

# Playwright test users are never cleaned up

## Description

The end-to-end suite creates a user per spec run and never deletes it. Found on
2026-08-06 with a routine look at the running stack: the `user` table held **80
rows**, of which 79 were test artifacts and one was the real
`admin@example.com`. Deleted by hand at the time; the leak itself is unfixed, so
the count starts climbing again with the next `bun run test`.

The mechanism:

- `frontend/tests/utils/random.ts:2` mints `test_${random}@example.com`.
- `frontend/tests/utils/privateApi.ts` creates the user through
  `PrivateService.createUser` (the local-env-only private route), with
  `full_name: "Test User"`.
- Nothing deletes it. There is no `afterAll`, no `globalTeardown`, and no
  teardown project in `frontend/playwright.config.ts` — verified by grep across
  `frontend/tests/`.

Inherited from the template rather than introduced here, and harmless to test
*correctness*: every spec makes its own user, so accumulation never causes a
failure. That is exactly why it went unnoticed for so long, and it is the reason
to fix it deliberately rather than wait for a red run that will not come.

What it does cost:

- The admin surface's user list becomes unreadable — 80 rows of `Test User` is
  the first thing you see on a screen meant for managing real accounts, and
  `admin.spec.ts` tests pagination against that same list.
- A local database that grows monotonically with test runs, with no signal that
  it is happening.

Note that 4 of the 79 were **superusers**, created by `admin.spec.ts`. Any
cleanup predicate that filters on `is_superuser = false` will silently leave
those behind — the manual cleanup very nearly did.

## Acceptance Criteria

- [x] Test-created users do not survive the run that created them. Prefer a
      Playwright teardown project or `globalTeardown` over per-spec deletion, so
      a spec that fails mid-way still cleans up — a leak that only happens on
      failure is worse than the current honest one.
- [x] The sweep matches superuser test accounts too. `admin.spec.ts` promotes
      some, and filtering them out is the obvious mistake here.
- [x] `admin@example.com` (`FIRST_SUPERUSER`) is never deleted, and there is a
      test or an explicit guard proving it. Deleting the superuser would break
      every subsequent run and the fix would look like the cause.
- [x] Decide whether cleanup runs against a dedicated test database or the dev
      one, and write down which. If it stays on the dev database, the deletion
      predicate is the only thing standing between a test run and real local
      data — that deserves to be stated where the next reader will find it.
- [ ] `bun run test` passes with the stack up, and the `user` table returns to
      its pre-run contents afterwards. Assert on that rather than eyeballing it.
      *Partly: the table-returns-to-baseline half is asserted by
      `tests/users.teardown.ts` and passes. `bun run test` itself still has 2
      pre-existing `graph.spec.ts` failures unrelated to users — the dev Neo4j
      holds 3 `Process` nodes from earlier extraction runs where the spec
      expects the gold graph's 1 (task 0046's shared-store problem, on the
      Neo4j side).*

## Notes

Same class of problem as task 0046 (Neo4j test isolation), on the Postgres side:
a test suite that shares a store with the running dev stack and does not put it
back. Worth reading 0046's conclusions before choosing an approach here — if it
lands on a dedicated-database answer, this should probably match rather than
invent a second pattern.

Out of scope: changing how the private `createUser` route works, or gating it
differently. It is already local-env-only, and that is a separate concern from
cleanup.
