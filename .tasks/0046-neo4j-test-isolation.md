---
status: backlog
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Neo4j tests cross-contaminate when two suites run at once

## Description

Found 2026-08-05 during task 0045, by an agent whose test runs kept failing in
ways its own changes could not explain — including failures in `test_baseline.py`
before it had written a line of code. Three different failure signatures, all
spurious.

**Cause:** the Neo4j-backed tests run against a *shared server*, and the
`connected_store()` fixture calls `clear()`. Every other backend gets an isolated
per-test artefact — `InMemoryGraphStore` is a fresh object, and the retired
SQLite store got a `tmp_path` file. Neo4j is the first backend where two
concurrent suite runs write to the same place, so one run wipes the other's data
mid-test.

It surfaced because two agents were working in parallel (0044 on the frontend,
0045 on the backend), both running `uv run pytest` against
`bolt://localhost:7687`. But agents are not the interesting case:

- **Two developers on one machine** hit it identically.
- **A developer running the suite while the app is up** against the same
  instance hits it.
- **CI** is safe today only because each job gets its own service container.

The failure mode is the bad kind: not a crash, but *plausible-looking* failures
in unrelated tests, which invite debugging the wrong thing. The 0045 agent lost
time to exactly that before diagnosing it.

**Workaround used, twice, successfully:** start a throwaway
`neo4j:5-community` on a spare port and point `NEO4J_URI` at it. That works but
is folklore — it is not written down, not automatic, and nobody hitting the
symptom for the first time will guess it.

### Independently confirmed, with a second cause (task 0044, same day)

The agent building the React view hit this too, without knowing 0045 had. Its
signatures: `assert 76 == 38` (the gold graph loaded twice), `cannot add edge:
source node 'step-1' does not exist`, and
`Neo.ClientError.Statement.EntityNotFound`. It measured a **~1 in 3 failure rate
running the suite back-to-back**, exclusively in `[neo4j]`-parameterised tests.

It also found a cause the first report missed: **`backend/tests/api/routes/
test_graph.py:54` leaks an unclosed `open_store(uri_from_env())` per Neo4j
test.** Leaked driver sessions are their own problem regardless of concurrency,
so fix that here too rather than only addressing isolation.

Two independent agents diagnosing the same thing from different directions is
good evidence this is real and not an artefact of one workflow.

**One hypothesis raised and ruled out.** The 0044 agent noticed a second Neo4j
container (`ariadne-neo4j-verify`) and suggested it might share the `:7687`
binding, which would make this finding "partly environmental rather than purely
a fixture-isolation defect". It does not:

```
ariadne-neo4j-verify   0.0.0.0:7688->7687/tcp
ariadne-neo4j-dev      0.0.0.0:7474->7474/tcp, 0.0.0.0:7687->7687/tcp
```

Separate container, separate host port, separate database — it was started on a
spare port *specifically* to avoid this. The timing rules it out independently:
0045 hit contamination before that container existed, and it was 25 minutes old
against a ~70-minute 0044 run. **This is a fixture-isolation defect, not an
environment artefact.** Recorded because the hypothesis is plausible-sounding
and would otherwise justify closing this task without fixing anything.

## Work

Make isolation the default rather than something you have to know about. Options,
roughly in order of preference — evaluate before committing to one:

1. **Per-run database.** Neo4j 5 Community allows exactly one user database, so
   a database-per-run is *not* available on CE. Confirm this before designing
   around it — if it holds, this option is out and that fact belongs in the task.
2. **Namespace the test data.** Give test fixtures a unique run scope (e.g. an
   extra label or property keyed to a per-session token) and have `clear()` and
   the read paths honour it. Avoids extra infrastructure, but it changes
   production code to serve tests, which needs justifying — and a `clear()` that
   only clears *some* nodes is a semantic change to the `GraphStore` protocol.
3. **Ephemeral container per run** (testcontainers, or scripted docker). Real
   isolation, no production-code change; costs container start time per run and
   a Docker dependency for local testing.
4. **Detect and refuse.** Cheapest honest option: have the fixture take an
   advisory lock or write a sentinel, and *fail loudly* — "another test run is
   using this Neo4j" — instead of silently corrupting. Does not fix concurrency
   but converts a misleading failure into an accurate one.

Whichever is chosen, the outcome must be that a developer who runs the suite
while something else is using the instance gets either a correct result or a
clear message — never a plausible-looking wrong answer.

### A second face of the same problem: `graph.spec.ts` seeds nothing

Found 2026-08-06. The Playwright graph suite reads whatever the dev Neo4j
happens to hold and asserts *gold-graph* content against it — "Inspect returned
item" must exist, the landscape must show exactly one `Process`
(`frontend/tests/graph.spec.ts:98`, `:134`). There is no seeding step anywhere:
no `beforeAll`, no fixture load, nothing.

So the suite passes only while the shared dev store coincidentally contains the
gold graph. Loading a real extracted graph to look at the UI — an ordinary thing
to do, and the reason the view exists — turns two specs red, with a failure
message about process counts that says nothing about the actual cause. Loading
nothing at all fails them too.

This is the same defect as the Python side (a suite sharing a mutable store with
whatever else is using it) and should be fixed by the same decision, not
separately. Whatever isolation this task lands on has to cover the frontend
suite: it needs a known graph, seeded by the run, torn down after.

Task 0049 solved exactly this shape on the Postgres side — a setup project
records the baseline, a teardown project restores it — and is worth reading as a
precedent before choosing an approach here.

### The documented green gate destroys the dev graph

Found 2026-08-06, twice, by two different agents in one day. `uv run pytest` at
the repo root — the command CLAUDE.md names as *the* green gate — runs the Neo4j
conformance suite as soon as `.env` is sourced, and `connected_store()` calls
`clear()`. So the standard verification step silently empties whatever graph the
developer was looking at.

Both agents hit it, and neither could have predicted it from the docs: one left
the store at 0 nodes and noticed only afterwards, the other had it happen
mid-task and spent time diagnosing Playwright failures it caused. The cost is
not data loss — the graph is re-extractable — it is that the failure is
invisible until something downstream fails for an unrelated-looking reason.

This is the sharp edge of the shared-store problem, and it is what makes the
task worth doing beyond tidiness: the gate and the demo cannot share a store.

## Acceptance Criteria

- [ ] Option 1 (per-run database) confirmed available or ruled out on Neo4j 5
      Community, with the finding recorded here.
- [ ] Two concurrent full-suite runs against the same configured Neo4j either
      both pass, or fail with a message that names the real cause. Demonstrate
      it — actually run two suites at once and paste the result.
- [ ] The chosen mechanism is the **default**, requiring no environment variable
      or prior knowledge to get right.
- [ ] If production code changes (option 2), the `GraphStore` protocol
      implications are stated explicitly — especially any narrowing of `clear()`,
      which currently means "empty the store" for every backend.
- [ ] CI keeps working and does not get slower without cause.
- [ ] Documented in `HOW_TO_TEST.md` and `CLAUDE.md`'s verification commands, so
      the workaround stops being folklore.
- [ ] `uv run pytest` passes with 0 skipped (`ARIADNE_REQUIRE_NEO4J=1`), ruff
      clean, gold-standard eval unchanged.

## Notes

Related: task 0040 introduced the shared-server backend; 0045 hit the symptom.
`backend/tests/neo4j_fixtures.py` holds the current probe and `connected_store()`.

Not urgent for correctness of the shipped product — this is a developer-experience
and test-trust problem. It is filed `high` because trust in the suite is what the
whole TDD workflow rests on: a suite that fails for reasons unrelated to the code
trains people to ignore failures.

Out of scope: making the *application* safe for concurrent writers. That is a
different question (and Neo4j handles it); this is only about test isolation.
