---
status: backlog
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Manual process creation + targeted extraction

## Description

Task 0030 has the LLM propose processes from whatever the documents happen to
describe. That is the right default for breadth — point it at a company's
documents and see what comes back — but it is the wrong tool when the user
already knows what they are looking for. A user who says "we have a returns
process, go find how it actually works" is supplying the single most valuable
piece of information in the whole pipeline: the process boundary. Making them
wait for the LLM to guess it, then correcting the guess, throws that away.

So there are two entry points into the same graph, and they compose:

- **Discovery** (0030): documents in, processes out.
- **Targeted** (this task): user names a process, extraction runs *against that
  process* over the given sources, attributing what it finds to it.

The targeted path is also the better story for accuracy. Extraction scoped to a
named process is a narrower, better-specified task than open-ended entity
extraction, and the user's name for the process is ground truth for entity
resolution rather than something to be resolved.

**This task introduces the first write path into the graph.** Everything today
is read-only by construction: `ariadne serve` builds a "read-only Starlette app"
(`web.py:60`) with no mutating routes, and writes happen only through the CLI
pipeline. Creating a process from the UI breaks that, and it deserves to be a
deliberate decision rather than a side effect — hence its own task. Get the
write path right here and 0034 inherits it.

Provenance is the thing most at risk. A user-created process has no document
behind it, so it cannot be evidenced the way extracted nodes are. It must not
silently look like an extracted, grounded fact. A human asserting "we have a
returns process" **is** evidence — good evidence, often better than a document —
but it is a different *kind*, and CLAUDE.md is explicit that corrections and
human input count as evidence too. Model it as such rather than leaving a hole.

## Acceptance Criteria

- [ ] A user can create a `Process` node by name, from the CLI and from the UI.
- [ ] A user-created process is backed by an `Evidence` node recording that it
      was human-asserted, by whom if known, and when — not left with an empty
      `evidence_ids`. `validate` must stay clean and `index.md` must not list it
      under "nodes without evidence".
- [ ] Human-asserted evidence is **distinguishable** from document-derived
      evidence, in the graph and in the UI. A reader must be able to tell "a
      person said so" from "a document says so" without opening the node. Decide
      the mechanism deliberately (a property on `Evidence` is the cheap option;
      a distinct evidence kind is the honest one) and write down why.
- [ ] Targeted extraction: run extraction over one or more sources scoped to an
      existing `Process`, attributing extracted steps to it via `part_of`.
      Available from the CLI (e.g. `ariadne extract --process <id>`) and from
      the UI.
- [ ] Targeted extraction narrows the prompt to that process rather than
      extracting everything and filtering afterwards — the point is a
      better-specified task for the model, not post-hoc selection.
- [ ] Extracted nodes that do **not** belong to the named process are not
      silently discarded. Either attribute them normally (unscoped) or report
      them; dropping them would lose real extracted information and make the
      targeted mode quietly lossy.
- [ ] The write path is a deliberate, minimal API surface — mutating routes are
      explicitly listed and everything else stays read-only. Do not make
      `build_app` generally writable.
- [ ] `ariadne serve` remains read-only **by default**; writes require an
      explicit opt-in flag. The server binds a local port and has no
      authentication, so a graph should not become mutable just because someone
      ran `serve`.
- [ ] Every mutation appends a `log.md` entry, same greppable format as
      `extract`/`resolve` (task 0028). Manual edits are exactly what a reader of
      the log most needs to see.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Depends on 0029 (the `Process` type must exist). It does **not** depend on 0030
— the two entry points are independent, and this one can land first if the
targeted path turns out to be the more useful demo.

Reuse `pipeline.py::run_extraction_pipeline` and the existing
`ExtractionProvider` protocol rather than adding a parallel extraction path. The
scoping should be a parameter threaded into the prompt, not a second
implementation. `FakeExtractionProvider` keeps the tests offline.

`resolution.py` matters here: a user-created process and an LLM-discovered one
describing the same thing will collide as soon as both paths run over the same
store. They should merge through the normal type-blocked clustering, with the
human-asserted name surviving as canonical. Cover that case — it is the seam
between this task and 0030 and it is where a demo will break.

Deliberately out of scope: general graph editing from the UI (editing or
deleting arbitrary nodes and edges), user accounts and authentication, and undo.
The first needs the human-in-the-loop review design CLAUDE.md defers to Phase 5;
the second is a multi-tenant concern explicitly excluded from v1. Creating a
process and running extraction into it is a deliberately narrow write surface —
keep it that way.
