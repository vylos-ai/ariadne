---
status: todo
priority: medium
owner:
created: 2026-08-06
updated: 2026-08-06
---

# `user-settings.spec.ts` theme-persistence test fails

## Description

`frontend/tests/user-settings.spec.ts:224` — "Selected mode is preserved across
sessions" — fails. This is the light/dark **theme** toggle, unrelated to the
graph view's 2D/3D mode toggle despite the similar name.

Attribution, because it was initially misread as a flake and then as task 0050's
doing, and it is neither:

- First seen during task 0049's verification run and reported as a flake, on the
  grounds that an isolated re-run of the file passed 17/17.
- Re-checked on 2026-08-06 after task 0050: it failed in a full run **and** in
  isolation, twice, which looked like reproducible rather than intermittent.
- Then **passed** in a full suite run later the same day (task 0053's gate,
  98/98). So it is genuinely intermittent, and the earlier "reproducible"
  reading was wrong — two failures in a row is not proof of determinism any
  more than one pass is proof of a fix.
- Confirmed **not** caused by 0050 by stashing that task's entire frontend diff
  and re-running: it fails identically without those changes. Same failure, same
  line.

So it either regressed earlier and went unnoticed, or the "passing" isolated run
during 0049 was itself the intermittent outcome and the test has been broken for
longer. Worth establishing which — `git log` on
`frontend/src/components/ui/theme*` and the settings route will say more than
guessing does.

The test's shape is a plausible source of trouble on its own: it opens a
dropdown (`theme-button`), conditionally clicks `light-mode`, reopens the
dropdown, asserts, reopens again for `dark-mode`, then logs out and back in.
That is several dropdown open/close cycles with no explicit waits, asserting on
`documentElement.classList` — a race between the menu animation and the class
landing is the obvious candidate, but confirm it rather than assuming it.

## Acceptance Criteria

- [ ] Establish whether the *feature* is broken or only the *test*. Toggle the
      theme by hand in a browser, log out, log back in, and see whether the
      choice actually survives. This decides everything else and takes a minute.
- [ ] If the feature is broken, fix the feature — theme persistence is
      user-visible and the test is doing its job.
- [ ] If only the test is broken, fix it without weakening what it checks. It
      asserts a real user-facing guarantee ("my theme survives a session"), so
      deleting the assertion or loosening it to a no-op is not a fix. Waiting on
      an explicit condition rather than a bare click is.
- [ ] `bun run test` passes cleanly from `frontend/`, with the stack up, twice in
      a row. One green run does not settle an intermittency question.

## Notes

Do not mark this fixed on the basis of a single passing isolated run — that is
exactly what caused it to be dismissed as a flake the first time.

The graph view's 2D/3D mode also persists across reloads (task 0050,
`localStorage` key `ariadne.graph.mode`) and has its own passing spec. Different
key, different feature; mentioned only because the two test names are nearly
identical and will be confused again.
