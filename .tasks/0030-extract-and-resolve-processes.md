---
status: backlog
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Extract and resolve `Process` nodes

## Description

Task 0029 makes a process representable. This task makes it *discovered* — the
step that turns Ariadne from "map one process by hand" into "collect all
processes of a company automatically", which is the product thesis.

Decision (2026-07-29): the LLM proposes processes during extraction, and entity
resolution merges the same process described across documents. The alternative —
deriving processes from weakly-connected components over `triggers` — was
rejected: a connectivity boundary is not a business-process boundary, and shared
`System`/`Role` nodes chain everything into one giant component on any real
graph, which is exactly the failure the shared-nodes decision in 0029 invites.

The honest risk: **LLM process boundaries will be inconsistent early.** The same
process gets called "returned order handling", "the RMA process" and "returns"
across three documents, and different documents cut the boundary in different
places. That is not a reason to avoid the approach — it is the reason entity
resolution exists (CLAUDE.md: "expect to spend disproportionate effort here").
Resolution already blocks candidate pairs by node type, so `Process` nodes form
their own block and become mergeable with no new machinery.

## Acceptance Criteria

- [ ] Extraction emits `Process` nodes and `part_of` edges. `ExtractedNode.type`
      already advertises the type list from `NODE_TYPES`, so `Process` reaches
      the prompt automatically once 0029 lands — verify that, then extend
      `extraction.py::_INSTRUCTIONS` to say explicitly what a process is and
      that steps should be attributed to one.
- [ ] `_INSTRUCTIONS` tells the model to name a process by what the **business**
      calls it, and not to invent one when a document only mentions isolated
      steps. A wrong process is worse than a missing one — it groups unrelated
      work under a confident-looking heading.
- [ ] `part_of` edges are evidence-backed like everything else. `Edge.__post_init__`
      already raises without `evidence_ids`; confirm extraction populates them
      rather than working around the check.
- [ ] Entity resolution merges duplicate `Process` nodes across sources.
      `_cluster_nodes` blocks by type, so this should work via `_label_similarity`
      already — verify with a test using two sources naming one process
      differently, and tune only if it demonstrably fails.
- [ ] When two `Process` nodes merge, their members merge too: `part_of` edges
      from both are retargeted to the surviving node, with no duplicates left
      behind. Cover this explicitly — it is the case most likely to be wrong.
- [ ] Merged-away processes are reported in the `resolve` log entry
      (`log.md` already records `N merged` — the count must include processes).
- [ ] Extraction over a multi-source run still namespaces ids
      (`pipeline.py::_namespace_id`) and resolution still collapses them. A
      `Process` node must survive that round-trip like any other node.
- [ ] A test covering the case that matters most: two source documents
      describing **two different** processes that share a `Role` and a `System`
      produce two `Process` nodes, and the shared Role/System are *not*
      duplicated into one per process.
- [ ] Baseline eval refreshed. `baseline.py::_LABEL_KEYS_TO_VARY` and
      `_scope_node_evidence_to_source` both hardcode `!= "Evidence"` — check
      whether `Process` should be varied like other labelled nodes.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

`FakeExtractionProvider`/`_DEFAULT_PAYLOAD` in `extraction.py` and
`FakeAdjudicator` in `resolution.py` keep the suite offline. Extend the canned
payload to include a `Process` node so the offline path exercises the new shape;
do not make tests depend on a live provider.

`resolution.py::_describe_node` already includes `type=` in the adjudicator
prompt, so the LLM adjudicator sees that it is comparing two processes. It may
need a hint that processes match on *what work they cover*, not on wording —
"RMA handling" and "returned order process" are the same thing, while "returns"
and "refunds" may not be. Only add this if a test shows the default fails.

Do not add a `Process`-specific similarity threshold as a first move.
`_FUZZY_MATCH_THRESHOLD`/`AMBIGUITY_FLOOR` are shared on purpose; a per-type
threshold is a real design change and needs evidence that the shared one is
wrong, not a hunch.

This is the **discovery** entry point: documents in, processes out. Task 0033
adds the complementary **targeted** one, where the user names a process first and
extraction runs scoped to it. They write to the same graph and will collide — a
user-created process and an LLM-discovered one describing the same thing must
merge through the normal type-blocked clustering. That seam is specified in 0033;
keep the resolution logic here general enough not to fight it.

Out of scope: process-to-process relationships (which process hands off to
which), hierarchy/subprocesses, and any human-in-the-loop review UI for
correcting a bad process assignment. All three are worth doing — the first two
need real multi-process data to design against, which this task is what
produces.
