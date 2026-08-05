---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Make node names first-class in Neo4j (captions, Cypher, agent queries)

## Description

Found 2026-08-05 by looking at the real graph in Neo4j Browser: every node
renders with the caption `["evidence-ema…` and all 25 nodes share one colour.
Neither is a Browser quirk — both fall out of how task 0040 writes nodes.

A `ProcessStep` in Neo4j today looks like this:

```
labels:  ["AriadneNode", "ProcessStep"]
keys:    id, seq, evidence_ids, properties
n.properties = "{\"name\": \"Open RMA\", \"description\": \"Customer emails support…\"}"
```

**The human-readable name is locked inside a JSON string.** `labels.py`'s
`_node_label()` derives it in Python by checking `name`/`label`/`summary`/
`source` inside `node.properties` — which works for the REST API and the vault,
but Cypher cannot see into a string property. Browser's caption heuristic
therefore falls back to `evidence_ids`, the only human-shaped value it can read.

**This is not a cosmetic problem.** CLAUDE.md's premise is a graph that AI agents
can walk. An agent writing Cypher cannot do:

```cypher
MATCH (n) WHERE n.name CONTAINS 'RMA' RETURN n
```

It would have to fetch every node and JSON-parse a string client-side. The same
applies to any human at a Cypher prompt, to Bloom-style tooling, and to the MCP
server if it ever exposes Cypher. Task 0040's acceptance criteria specified that
*node types* map to labels — correctly — but never said the *display name* had to
be a first-class property, so nothing caught this.

## Work

### 1. Write a derived `name` property (the substantive fix)

On every node write, set a top-level `name` property from
`labels._node_label(node)`. Use `name` specifically: it is what Neo4j Browser,
Bloom and most tooling probe for first.

**It is derived data, and that has to stay true:**

- `properties` (the JSON blob) remains the **source of truth**. `name` is a
  projection of it, never read back as authoritative.
- It must be **rewritten on every node write**, so it can never drift from the
  JSON. An update that changes `properties.name` must update it.
- `node_from_dict` must **ignore** it. The conformance suite asserts that a graph
  read back from Neo4j equals the same graph in `InMemoryGraphStore`; if `name`
  leaks into the domain model that equality breaks, and that test is the thing
  keeping the backends honest.
- `_node_label()` returns `""` for a node with no usable key. Decide whether to
  write an empty string or omit the property, and say which. Prefer omitting —
  an empty caption is worse than Browser's fallback to `id`.

### 2. Decide what to do about `:AriadneNode` and colour

Every node carries `:AriadneNode` (added by 0040 so one uniqueness constraint on
`id` could be declared) plus its type label. Browser draws all nodes with one
colour because of it.

**Investigate before changing anything — there is a real correctness trade-off:**

- `:AriadneNode` buys a **single global uniqueness constraint on `id`**. Replacing
  it with nine per-label constraints is weaker: it would permit two nodes sharing
  an `id` under different labels, which `InMemoryGraphStore` (a dict keyed by id)
  can never do. That divergence would be a genuine backend inconsistency, not a
  styling preference.
- So do **not** simply drop `:AriadneNode` to get colours. Options to weigh:
  ship a Browser style sheet (`.grass`); check whether label order or Browser's
  per-label legend styling can be influenced; or accept that a one-time manual
  restyle in Browser is fine and document it.
- Whatever is chosen, **record the reasoning** — the next person to look at a
  monochrome graph will otherwise reach for the constraint again.

Note this affects Neo4j-native tooling only. The React view (task 0044) gets its
labels from the REST API via `_node_label()` and is unaffected.

## Acceptance Criteria

- [x] Nodes written to Neo4j carry a top-level `name` property derived from
      `labels._node_label(node)`.
- [x] `name` is refreshed on every write, including updates that change the
      underlying label key — cover the update path with a test, that is where
      derived data rots.
- [x] **Round-trip equality is preserved**: a graph written through Neo4j and
      read back still equals the same graph through `InMemoryGraphStore`. The
      existing conformance suite must pass **unchanged** — `name` must not appear
      in the domain model.
- [x] A node whose `_node_label()` is empty is handled deliberately (documented
      choice), not left writing `""`.
- [x] A test asserts the Cypher path actually works, e.g.
      `MATCH (n:ProcessStep) WHERE n.name = 'Open RMA' RETURN n` finds the node —
      that is the capability this task exists to add, so test it through Cypher
      rather than through the Python API.
- [x] Existing Neo4j graphs get the property without a manual reload: either a
      documented backfill (`MATCH (n:AriadneNode) …`) or a note that re-ingesting
      is the supported path. Do not leave existing data silently half-migrated.
- [x] The `:AriadneNode`/colour question is investigated and the decision recorded
      in this file with its reasoning — including why the uniqueness constraint
      makes "just drop the label" the wrong reflex.
- [x] `uv run pytest` passes (export `NEO4J_USER` / `NEO4J_PASSWORD` first, or the
      Neo4j tests skip), `uv run ruff check .` and `uv run ruff format --check .`
      clean.
- [x] Gold-standard eval unchanged: node f1 `0.641025641025641`, edge f1
      `0.2894736842105263`, grounding `0.9882352941176471`, violations `0`.

## Decisions

### `name` is written as `SET n.name = $name` with `null` for "no label"

One unconditional clause in `add_node` covers all three cases — write, refresh,
and delete — because Cypher removes a property assigned `null`. There is no
branch that could skip the refresh, which is the failure mode derived data
normally has. `_node_label()` returning `""` maps to `null`, so a node with no
usable label key carries **no** `name` at all: Browser then falls back to `id`,
which is more useful than a blank caption.

The property is write-only. `_node_from_record` never reads it, so `properties`
stays the single source of truth and the conformance suite (unchanged) still
proves Neo4j and `InMemoryGraphStore` return equal graphs.

### `:AriadneNode` stays; colour is fixed in a Browser style sheet

Investigated and deliberately **not** changed. The shared label is what allows a
*single global* uniqueness constraint on `id`. Nine per-label constraints — the
obvious swap if you want Browser to colour by type — are strictly weaker: they
permit two nodes with the same `id` under different labels, which
`InMemoryGraphStore` (a dict keyed by `id`) cannot represent. That would be a
genuine divergence between the two backends, introduced to change a colour.
`clear()` and every read also scope through the label, so dropping it would
either widen `clear()` to the whole database or need nine-way label matching.

Colour is presentation, so it is fixed in the presentation layer:
`docs/neo4j-browser.grass` gives each `NodeType` its own colour and a `{name}`
caption. Browser applies matching style rules in file order with later ones
winning, so the file declares `node.AriadneNode` first (which also prevents
Browser appending an auto-generated rule for it) and lets the type rules
override. Import it via Browser's gear → Graph Stylesheet; a manual restyle
from the legend reaches the same place, the file only makes it repeatable.
None of this touches the React view, which labels nodes via the REST API.

### Migration: re-write the nodes through the store

Documented in `docs/data-model.md` §2. `add_node` is an upsert and `seq` is
`ON CREATE` only, so reading every node and adding it back rewrites `name`
without disturbing order, edges or properties. A pure-Cypher backfill was
rejected: it would have to parse the JSON blob (APOC) and would duplicate
`labels.py`'s key-fallback order in a second language. Verified on the live dev
instance holding the gold graph — names stripped, 0/25 present; after the
one-liner, 25/25 present, 38 edges and `seq` ordering unchanged.

## Notes

Out of scope: exposing Cypher through the MCP server, moving traversal to Cypher
(still `query.py`'s job in Python), and any change to the REST API or the React
view.

A live Neo4j holding the Phase 0 gold graph is at `bolt://localhost:7687`
(container `ariadne-neo4j-dev`, `neo4j` / `localdevpassword` — throwaway local
dev credentials, never commit them). `step-open-rma` is a good test subject: its
`properties.name` is `"Open RMA"`.
