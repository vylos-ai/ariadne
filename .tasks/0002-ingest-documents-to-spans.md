---
status: todo
priority: high
owner:
created: 2026-08-24
---

# Ingest: documents to addressable spans

## Description

Increment 1, and the foundation everything else rests on. Nothing in Ariadne
works without addressable evidence: a citation must point at *text*, not at a
filename.

Upload raw material into an engagement, extract text, and slice it into spans
with exact offsets. Spans are the unit every later citation references.

Connectors (IMAP / Graph API) are deliberately out of scope — keep the ingestion
boundary clean so they can feed the same pipeline later.

## Acceptance Criteria

- [ ] `Document` model: `engagement_id`, `kind`, `filename`, `text`,
      `source_date`, `content_hash`. Alembic revision included.
- [ ] `kind` is one of `observation` / `measurement` / `assertion` and is
      **required at upload** — the uploader chooses it, it is never guessed. A
      request omitting or misspelling it is rejected with 422.
- [ ] Upload accepts `.txt`, `.eml`, `.mbox` and `.csv`. An `.mbox` explodes into
      **one `Document` per message**, each with its own `source_date` taken from
      the message headers.
- [ ] `Span` model: `document_id`, `ordinal`, `start`, `end`, `text`. Chunking is
      deterministic — the same input always yields the same spans.
- [ ] **Offsets are exact**: for every span, `span.text == document.text[span.start:span.end]`.
      Asserted directly over a real multi-message `.mbox` fixture, not a
      hand-written string.
- [ ] Ingest is idempotent by `content_hash`: re-uploading identical content
      creates no duplicate `Document` and no duplicate spans, and reports it as
      skipped rather than failing.
- [ ] Upload and read are scoped to the engagement's owner; another user gets 404
      (consistent with task 0001).
- [ ] `uv run pytest && uv run ruff check . && uv run ruff format --check .` pass.

## Notes

Span granularity is deliberately left open — pick something defensible
(sentence- or paragraph-ish, with a size bound) and write the reasoning into the
module docstring. It is tuneable later; exact offsets are not.
