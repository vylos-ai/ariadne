---
status: done
priority: high
owner:
created: 2026-08-05
updated: 2026-08-05
---

# Decide the React graph renderer (NVL / neo4j-viz vs. port vs. OSS)

## Description

Task 0042 deletes `static/graph.js` — 876 lines of hand-rolled interactive SVG
graph rendering with selection, neighbour highlighting, pan/zoom and physics
(task 0032), wired to the process filter from task 0031. Something has to
replace it in the React app, and shadcn/ui has no graph component. This spike
decides what, on evidence, and delivers a recommendation rather than a
migration.

Moving to Neo4j makes its visualization stack worth evaluating properly — these
are the libraries behind Bloom, and they are built for exactly this data shape.
But adopting them couples the presentation layer to one storage backend, which
cuts against CLAUDE.md's core bet that **the graph is the source of truth and
every visualization is a projection generated on demand**. That tension is the
thing this spike has to resolve, not hand-wave.

For context on what is *not* in question: Neo4j Browser (bundled, free, `:7474`)
comes for free with task 0040's label mapping and is the developer/consulting
debugging surface. It is not a candidate here — it needs DB credentials and
exposes raw Cypher, so it is not shippable as product UI. Neo4j Bloom is also
not a candidate: it requires Enterprise Edition or a separate Bloom licence,
which rules it out for a self-hostable product.

## Acceptance Criteria

- [x] **Licensing gate resolved first, before any prototype code.** Determine the
      actual terms of NVL (`@neo4j-nvl/*`) and `neo4j-viz` by reading
      `LICENSE.txt` in the published packages — the docs point at a "Licenses and
      disclaimers" page rather than declaring an OSS licence, so this cannot be
      taken on trust. If redistribution in a commercial, self-hostable product is
      not permitted, **stop and record that as the finding**; the decision then
      falls to a React port of `graph.js` or an OSS renderer.
- [~] ~~At least two candidates prototyped against a real extracted graph~~ —
      **superseded, see Decision below.** The gate closed on the only candidate
      that needed empirical comparison; the remaining choice was settled on
      architecture and maintenance-risk grounds by the project owner rather than
      by prototype. Cheaper, and a legitimate way to decide it.
- [x] Backend coupling assessed: the chosen renderer draws from the existing
      `/api/v1/graph` JSON and never talks to Neo4j directly, so CLAUDE.md's
      "every visualization is a projection" bet holds.
- [x] A written recommendation lands in this file. Implementation is spun out as
      task 0044. **This task does not do the migration.**

## Finding: the licensing gate is CLOSED (2026-08-05)

**NVL and `neo4j-viz` are ruled out.** Verified by reading `LICENSE.txt` in the
published `@neo4j-nvl/base@1.2.1` package (`npm pack`), not from docs or
secondary sources. `package.json` declares `"license": "SEE LICENSE IN
'LICENSE.txt'"`, and that file is short and unambiguous — it is quoted here in
full because it is the whole basis of the decision:

> Neo4j, Inc. License Agreement for Neo4j Visualization Library™
>
> The Neo4j Visualization Library ("NVL" or "NVL Software") may only be used
> with (i) the Aura software as a service offering that is subject to the Neo4j
> Aura Terms of Service ("Cloud Agreement") or (ii) the proprietary commercial
> graph database products developed by Neo4j and made available to its customers
> for download through the Neo4j web site that is subject to the Neo4j
> Subscription Agreement ("Software Agreement"). NVL is "Client Software" as
> defined in the Cloud Agreement or "Software" as defined in the Software
> Agreement.

Ariadne runs **Neo4j Community Edition** (GPLv3, task 0040) — which is neither
Aura nor a proprietary commercial product under a Subscription Agreement. NVL is
therefore not licensed for this stack.

**`neo4j-viz` — corrected 2026-08-05 after review.** An earlier draft of this
task said it "is a Python wrapper around NVL and inherits the restriction". That
was asserted rather than verified, and it is imprecise. What inspecting
`neo4j_viz-1.7.0-py3-none-any.whl` actually shows:

- Its own declared licence is **GPLv3** (Neo4j Sweden AB), with a commercial
  agreement able to supersede it — *not* the NVL terms above.
- It **does** bundle NVL: a 5.2 MB JS blob at
  `neo4j_viz/resources/nvl_entrypoint/widget.js` (plus a second copy under
  `resources/streamlit_v2/`), both carrying NVL fingerprints. So the packages are
  genuinely related, which is what the original claim was groping at.
- Its `LICENSE` defers to `NOTICE.txt` and `LICENSES.txt` for third-party
  components — **and neither file is shipped in the wheel.** The exact terms
  covering the bundled NVL are therefore undocumented in the distributed
  artifact.

It is ruled out regardless, for three independent reasons, none of which is the
one originally given: it is a **Jupyter/Streamlit widget, not a React
component** (architecturally wrong for this frontend); it is **GPLv3**, which is
a real constraint for a commercial self-hostable product; and it ships a vendored
NVL whose licensing the package does not document.

This would only change if Ariadne moved to Neo4j Aura or a paid Enterprise
subscription. That is a commercial decision, not a technical one, and it is not
on the table — so the gate stays closed.

**The gate did its job.** It was placed first specifically so this would surface
before prototype effort, and it cost one `npm pack` instead of a week of work on
a renderer that could never ship.

### What remains

The surviving candidates are all permissively licensed or already ours:

- **A React port of the deleted `static/graph.js`** — 876 lines, recoverable from
  both `git show f8d3499`/`a389b66`/`63c7f47` and the pre-restructure snapshot.
  Not a from-scratch build: it already implements the domain-specific behaviour
  (evidence display, process filtering, neighbour highlighting, deterministic
  layout, drag-to-pin, reduced-motion) that the 13 deleted tests pin.
- **cytoscape.js** (MIT) — mature, large, batteries-included.
- **react-force-graph** (MIT) — canvas/WebGL, strong at scale.

All three render from the existing `/api/v1/graph` JSON, so none couples the
presentation layer to Neo4j — which keeps CLAUDE.md's core bet intact (every
visualization is a projection, the graph is the source of truth).

## Notes

Sequence after 0040 — a prototype needs a live Neo4j to render from, and the
label mapping from 0040 is what makes Neo4j-native tooling worth anything.

Candidates worth including beyond NVL/neo4j-viz if the licensing gate closes:
`react-force-graph`, `cytoscape.js`, `sigma.js`, or a direct React port of
`graph.js`. The port is not a consolation prize — it already implements the
domain-specific behaviour (evidence display, process filtering) that a generic
library would need building from scratch.

Judge on whether a human can check a fact against its evidence quickly. That is
what the UI exists for (`web.py`'s module docstring: "let a human check every
fact against its evidence"), not on which demo looks best.

## Decision (2026-08-05)

**Renderer: `r3f-forcegraph` on React Three Fiber (three.js/WebGL). 2D first,
3D exploration mode as a follow-up.**

Decided by the project owner, on two grounds worth recording because they
override what this task originally proposed:

**1. The prototype's tests must not constrain the stack.** The original plan
treated a React port of `graph.js` as front-runner partly because 13 deleted
tests already described its behaviour. That is sunk-cost reasoning. Ariadne is
exploring what a knowledge graph for AI agents should be, and it should run the
best stack available rather than the one that was prototyped quickly. Those
tests are hereby reclassified: a **specification of required behaviour**, carried
into task 0044 as acceptance criteria — not a reason to keep the implementation
that satisfied them. Where a behaviour does not translate (deterministic *SVG*
layout is meaningless on a GPU) it is dropped explicitly, not quietly.

**2. `graph.js` cannot reach the target visual maturity, and closing the gap is
the wrong project.** It renders SVG DOM — one element per node, composited on the
browser main thread, running out of road in the low thousands of elements. Depth,
GPU instancing, post-processing and a real 3D camera are not a polish gap above
that; they are a different rendering tier. Matching them means writing a WebGL
renderer — exactly the dependency being avoided — and would turn Ariadne into a
graph-rendering-library project.

### Why this layer of the stack, specifically

The `vasturiano` force-graph ecosystem is effectively one maintainer. That risk
was raised and is real; the mitigation is not optimism but **choosing the layer
where we own the scene**:

| Layer | If it goes unmaintained |
|---|---|
| `react-force-graph` (all-in-one) | owns the canvas — high lock-in |
| **`r3f-forcegraph`** ← chosen | thin React Three Fiber binding |
| `three-forcegraph` | generates a `THREE.Object3D` |
| `d3-force-3d` | physics only; small, forkable |
| `three.js` | the actual renderer — huge community, not at risk |

At the chosen layer the dependency's only job is *generating meshes from a force
layout*. We own canvas, camera, lighting, materials and interaction, so the
failure mode is forking a mesh generator rather than rebuilding rendering.

**Maintenance status, corrected 2026-08-05 after review.** An earlier draft said
`react-force-graph` was "published four days prior". That was wrong — it repeated
a search-engine summary instead of checking the registry. `npm view` gives
`react-force-graph@1.48.2` published **2026-02-04**, about six months before this
task, with `react-force-graph-2d`/`-3d` at 1.29.1 on the same day. Six months is
a normal cadence for a stable library and the project has shipped continuously
since 2018, so the *conclusion* — actively maintained, this is insurance rather
than triage — stands. The stated fact was off by ~45×, and a decision document is
only worth as much as its evidence.

**Rejected:** `sigma.js` (WebGL, two maintainers + `graphology` — best bus
factor, but 2D-only, so none of the three.js depth/lighting that motivated the
choice); `cytoscape.js` (mature, large, still leaves all domain behaviour to
build); a React port of `graph.js` (ground 2 above).

**On 2D-first:** for *reading* a graph, 3D is frequently worse than 2D —
occlusion, depth ambiguity, harder comparison. The daily job is checking a fact
against its evidence, so the readable view ships first. Because
`three-forcegraph` takes a `numDimensions` setting, 2D and 3D are the same
renderer with a different layout and camera — a mode toggle later, not a rewrite.
