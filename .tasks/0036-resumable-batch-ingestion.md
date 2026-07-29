---
status: done
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Resumable, idempotent batch ingestion

## Description

Ariadne's goal is mapping *all* of a company's processes, which means ingesting
document sets in the hundreds or thousands. `run_extraction_pipeline`
(`src/ariadne/pipeline.py:93`) cannot survive that today, for three reasons that
are independent of any queue or worker infrastructure.

**1. Batch shape silently changes node ids.** Line 110 computes
`namespace = len(source_paths) > 1`. Namespacing is therefore decided by how many
documents were passed to *this call*. The same corpus produces different ids
depending on how it was chunked: 500 documents in one run are namespaced, the
same 500 fed as ten batches of fifty are namespaced against different batch
boundaries, and fed one at a time they are not namespaced at all and silently
collide. This is a latent correctness bug that only manifests once ingestion is
batched — which is exactly what is about to happen.

**2. Nothing is resumable.** A single `InMemoryGraphStore` accumulates in RAM and
is written once at the end (line 117). A crash, a malformed LLM response, or a
rate-limit failure at document 480 of 500 loses all 480 — and the API spend that
produced them. At corpus scale that is the difference between "retry it" and
"we cannot afford to retry it".

**3. The store factory is bypassed.** Line 109 hardcodes `InMemoryGraphStore()`
instead of `graph_store.open_store()` (task 0024), so a batch run cannot stream
into SQLite even though the backend exists and was built for exactly this.

Fixing these three gives restartable, idempotent, incremental ingestion — which
is most of what a job queue would have been wanted for.

**A queue is explicitly not part of this task.** Bounded-parallelism over
documents is roughly twenty lines when wall-clock actually hurts, and the
bottleneck will be provider rate limits rather than CPU, so retry-with-backoff
matters more than concurrency. A broker-backed queue (Celery/RQ/Redis) earns its
place only when jobs must outlive a CLI process — plausible once tasks 0033/0034
let users trigger extraction from the browser, not true today. Deliberately
deferred, recorded so the deferral is a decision rather than an oversight.

## Acceptance Criteria

- [x] Namespacing is unconditional — the `len(source_paths) > 1` conditional is
      removed. Node ids depend only on source content, never on batch shape.
      Entity resolution collapses duplicates as designed either way.
- [x] A test proves batch-shape independence: the same N documents ingested as
      one run, as several runs, and one-at-a-time all produce the same graph.
      This is the criterion that matters most — it is the bug users cannot see.
- [x] `run_extraction_pipeline` goes through `graph_store.open_store()` rather
      than hardcoding `InMemoryGraphStore`, so a batch can stream into SQLite.
      The existing `.json` behaviour and output layout stay the default.
- [x] Each document's nodes and edges are committed as that document completes,
      not accumulated and written once at the end.
- [x] Ingestion is idempotent per document: a document whose `Evidence` node is
      already present in the target store is skipped. Reuse
      `_source_evidence_id` (`pipeline.py:21`) — it is already a content hash of
      the source text and is exactly the right key. Note it keys on *content*,
      so a renamed file is correctly recognised as already-ingested, and an
      edited file is correctly treated as new.
- [x] Ingestion can therefore resume: re-running an interrupted batch over the
      same source set completes the remaining documents and re-does none of the
      finished ones. Cover this with a test that simulates a mid-batch failure.
- [x] A single document failing (provider error, unreadable file, malformed
      response) does not abort the batch. Record the failure, continue, and
      report a summary at the end. Exit non-zero if any document failed, so
      scripted use can tell.
- [x] Progress is visible for long runs — a per-document line at minimum. A
      silent multi-hour run is indistinguishable from a hung one.
- [x] One `log.md` entry per batch run (task 0028 format), recording documents
      ingested, skipped, and failed.
- [x] A dry-run/estimate mode: report how many documents would be ingested
      versus skipped, without calling the provider. "What will this cost before
      I start" is the first question a real corpus raises.
- [x] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Sequenced before task 0030 — discovery-mode extraction across a whole document
set is the first thing to hit all three problems at once. Best done after 0035
so the store work lands against the SQLAlchemy implementation rather than
needing a second pass.

Vault rendering is currently the tail of the same function (line 118). Rendering
the entire vault after every document would be wasteful at corpus scale; render
once at the end of a batch, and keep `render_vault`'s existing behaviour of
regenerating node pages while never truncating `log.md`.

The per-document commit changes failure semantics: a partially-ingested graph
becomes a normal, expected state rather than an error. That is the point — it is
what makes resumption possible — but `validate` should stay meaningful on such a
graph, so check that a partial graph does not report as corrupt.

Out of scope, and deliberately: concurrency and parallel extraction, retry with
backoff on provider rate limits, any broker or worker pool, and scheduling.
Add concurrency when wall-clock measurably hurts, with real numbers rather than
an assumption about where the time goes.
