# The process model: a tree over a DAG

A living document, in the same spirit as `docs/data-model.md`: it records
decisions and the alternatives they rejected, so they are not re-litigated. It is
not a description of code — at the time of writing, none of it is implemented.
Phase A (task 0062) hand-built the model against real source material to find out
whether it survives contact with a messy process before any code is written.

Last updated 2026-08-17.

## 1. The split

**Control flow is a tree. Data and resources are a DAG.**

| Layer | Node types | Shape |
| --- | --- | --- |
| Tree | `Process`, `Step`, `Decision` | Strict tree. Exactly one parent. No cycles. |
| DAG | `DataElement`, `Activity`, `Role`, `System` | Directed acyclic. Multi-parent is the point. |
| Provenance | `Evidence` | Unchanged, still first-class. |

The two layers are joined by **decision predicates that reference data elements
by id**. That is the only structural link between them, and it is deliberate: it
means "what does this decision depend on" has one answer, computed rather than
inferred.

### Why, and what this replaces

The previous model was one homogeneous property graph — 9 node types, 10 edge
types, everything connectable to everything. It produced a hairball, and tasks
0054–0060 are a long grind trying to make that hairball legible. The outcome of
that grind is itself the finding: `frontend/src/components/Graph/model.ts` had to
invent a split — `SPINE_TYPES` (`ProcessStep`, `Decision`, `Exception`) versus
`SHARED_TYPES` (`Role`, `System`, `DataObject`, `Policy`) — purely in order to
draw the graph. The split was discovered by hand in the presentation layer and
never made it into the model.

The brief already contained the justification without drawing the conclusion:
`Role`, `System`, `DataObject` and `Policy` are "deliberately never `part_of`
anything — they are shared across processes, and that cross-process reach is the
structure the graph exists to expose." That sentence describes a second layer.

**Rejected:** keeping one graph and treating the split as a rendering concern.
That is the status quo, and it means every consumer — layout, query, export, and
any future agent — has to rediscover the same distinction independently and may
disagree about it.

## 2. The test that decides which layer something goes in

> Does re-executing it change the state of the **case**, or only the state of
> your **knowledge** about the case?

State-changing → tree. Knowledge-acquiring → DAG.

This is what makes the tree honest. Most apparent control-flow loops are not
process iteration, they are **predicate evaluation**. "Inspect → damaged? →
request more info → inspect again" is not a loop; the tree is `Inspect item →
(damaged) → replace`, and the back-and-forth is acquiring the data needed to
evaluate "damaged". Requesting information changes only what you know. Issuing a
refund changes the case.

**Rejected:** modelling apparent loops as back-edges outside the tree. It would
have preserved a surface reading of the transcripts at the cost of the invariant
that makes Reingold–Tilford exact, and the hand-build found no case that needed
it (§7).

## 3. Edge types

Node types: 9 → 8. Edge types: 10 → 9.

| Edge | From → To | Notes |
| --- | --- | --- |
| `then` | tree → tree | The tree edge. One parent enforced. Carries `outcome` and `exceptional` in properties. |
| `instance_of` | `Step` → `Activity` | What makes two duplicated tree positions one thing. |
| `reads` | `Step`/`Decision` → `DataElement` | was `requires` |
| `writes` | `Step` → `DataElement` | was `produces` |
| `performed_by` | `Step` → `Role` | was `owned_by` |
| `uses` | `Step` → `System` | new; previously implicit |
| `derived_from` | `DataElement` → `DataElement` | **multi-parent — this is where the DAG lives** |
| `sourced_from` | `DataElement` → `System`/`Role` | terminates a derivation chain |
| `evidenced_by` | any → `Evidence` | unchanged |

**Dropped:** `triggers` (→ `then`), `escalates_to` (→ an ordinary tree branch
with a different `performed_by`), `depends_on` (→ `derived_from` / `reads`),
`contradicts`, `supersedes`, and **`part_of`**.

`part_of` deserves a note: it was 10 of the old gold standard's 38 edges, and it
is gone entirely because **tree ancestry replaces it structurally**. A step's
process is its tree root. A quarter of the edge count was spent stating something
the tree already says.

`supersedes` is dropped rather than carried. The temporal/reification model in
the brief is real and unbuilt; carrying an unused edge type across a re-model
would be carrying a decision nobody has made yet.

## 4. Predicates

A `Decision` carries a structured predicate in `properties["predicate"]`: an
expression tree whose leaves reference `DataElement` ids.

```json
{"op": "and", "args": [
  {"op": "eq", "left": {"element": "data-tags-present"},  "right": {"const": true}},
  {"op": "eq", "left": {"element": "data-item-worn"},     "right": {"const": false}},
  {"op": "eq", "left": {"element": "data-item-damaged"},  "right": {"const": false}}
]}
```

**Rejected:** prose criteria plus a declared list of dependencies (more
extractable, but the predicate stays unevaluable); prose only, with dependencies
inferred in a later pass (the link between the two layers would itself be an
inference rather than a stated, evidenced claim).

**Stated cost, up front:** this is the hardest thing to ask an LLM to produce
from a messy transcript, and it is the most likely thing to fail at Phase D. The
mitigation is task 0039's lesson — the predicate goes in the **Pydantic output
schema**, so it is validated rather than merely requested. A predicate that
cannot be produced is surfaced as a violation and never synthesised: a fabricated
predicate is a claim about the business that no evidence supports.

## 5. Reconvergence

When two branches end in the same real activity, **the tree position is
duplicated and the identity is shared** — two `Step` nodes, both `instance_of`
one `Activity`.

This looks like a defect and is the load-bearing decision. It forces a
distinction the old schema did not have: **a tree node is a position in the
process, not an activity.** The activity — like the role, the system and the
data — is an entity in the DAG layer, where it exists once and is referenced
twice.

Two consequences worth stating:

- Entity resolution runs **only on the DAG layer**. Tree positions are never
  merged, because duplication there is correct. This shrinks the domain of the
  repo's hardest open problem (task 0047: "Refund customer" / "Process refund"
  still under-merge) rather than growing it.
- `instance_of` is **optional** — present only where two or more positions are
  the same activity. A step whose activity occurs once needs no `Activity` node.
  Making it mandatory would have doubled the node count of the hand-built fixture
  to no benefit. YAGNI, per the repo conventions.

**Rejected:** allowing join edges where branches genuinely reconverge. The tree
becomes a DAG, Reingold–Tilford needs a computed spanning tree, and the tree then
reshapes as data arrives — moving nodes for reasons nobody asked for, which is
task 0057's flicker complaint arriving by a new route.

## 6. Automation readiness is computed, never stored

For each `Decision`: collect the elements its predicate references, walk
`derived_from` and `sourced_from` transitively, and classify where each chain
terminates.

| Class | Meaning |
| --- | --- |
| `system-backed` | Some chain terminates at a `System`. Machine-readable today. |
| `HUMAN-ONLY` | Terminates only at `Role`s. Exists, but only in someone's head. |
| `UNSOURCED` | Terminates nowhere. A genuine data gap. |

A decision is automatable when every element it reads is `system-backed`.

The three-way split is a **refinement discovered during the hand-build**. The
original plan said "check the chain terminates at a `System` or `Role`", which is
too coarse: it collapses "we have this data" with "a human has this data", and
the difference between those two is the entire question when you are deciding
what can be automated.

Nothing prescriptive is written into the graph. The graph says what is; the
readiness computation says what follows. **Rejected:** storing
`automation_ready` / `data_gaps` as node properties — it would put an opinion
behind the evidence boundary, where it would look like a fact.

## 7. What the hand-build found

Task 0062 built `backend/tests/fixtures/returned_order/gold_tree.json` by hand
from the three real source documents. 35 nodes, 60 edges, zero violations of the
invariants above. What that exercise actually turned up:

**Inspection is not a step.** The old gold standard has "Inspect returned item"
as a `ProcessStep`. Under §2's test it dissolves: inspecting changes only what
you know. It became three `DataElement`s (`tags-present`, `item-worn`,
`item-damaged`) sourced from the `Warehouse` role, plus a `Decision` that reads
them. This is the single largest change and it is why the tree is small — 7
steps and 2 decisions, against a 10-node spine before.

**No state-changing loop survived.** The escalation Priya complains about — she
logs a reship but cannot trigger it — is not a loop. It is a **change of
performer mid-tree**, visible structurally as `performed_by` switching from
`Warehouse` to `Ops` between `step-record-inspection-approved` and
`step-create-replacement-order`. The "manager rejects → renegotiate → resubmit"
pattern that was the worry does not appear in this material. **Loops stay
forbidden**; revisit only if a real one turns up in a second process.

**The predicates were read, not invented.** The ops lead says the inspection
criteria outright: "she's checking basically two things — are the tags still on,
and does it look unworn/undamaged", and then "that's policy, not really a
judgment call". That sentence is the strongest available evidence that a
structured predicate is the right representation, and it came from a transcript
rather than from the model.

**`Policy` was dropped and nothing was lost.** The "final sale if worn" rule *is*
the predicate on `decision-item-passes-inspection`. A policy that governs a
decision and a predicate that expresses one were two names for the same thing.
This also makes task 0048 (extraction wrongly emits `part_of` from `Policy`)
moot.

**The computed gaps match the reported pain, without being told.** The readiness
computation says the inspection decision is `BLOCKED` on three human-only
elements, and that the reship/refund decision is `AUTOMATABLE`. Independently,
the transcripts say the reship handoff is the daily irritation — Priya has the
data and no way to act on it, and reships "sit for a day sometimes". The model
found the automatable-but-manual step from structure alone. `Received size` is
also human-only, sourced only from the customer's word, which is exactly why
nobody in the thread can say whether the picking error was ops or the warehouse.

### What did not fit

Recorded rather than quietly smoothed over.

- **`Edge` has no `properties` field.** Branch `outcome` and the `exceptional`
  flag have to live on the `then` edge, and today's `Edge` dataclass carries only
  `type`, `source`, `target`, `evidence_ids`. Phase B must add it.
- **N-way branches are awkward.** "Reship or refund" is modelled as a boolean
  `eq` against `"reship"`, which works for two outcomes and does not generalise.
  A three-way branch needs either a chain of binary decisions or an operator that
  returns a value rather than a boolean. **Unresolved** — deliberately left until
  a real n-way branch appears.
- **Physical arrivals were folded away** — "item comes back to the warehouse" is
  not in the tree. This was raised as a possible missing `Event` type and
  **resolved 2026-08-17: no fourth tree type.** The reasoning is that it is not
  an event at all, it is a change of *location*, and a location is not process
  structure — "Warehouse" and "Office" carry no process meaning. If a location
  ever matters it is a `DataElement` in the DAG layer, not a step in the tree.
  **Rejected:** an `Event` node type for inbound shipments, customer replies and
  elapsed dates. It would have earned its place only if the tree needed to branch
  on the arrival itself, and it does not — the tree branches on what inspection
  *found*, which is already modelled.
- **Frequency and reliability are deliberately not modelled.** The sources are
  full of it: denials happen "maybe 1 in 20 times", the denial email "gets
  forgotten some of the time", reships "sit for a day sometimes". **Resolved
  2026-08-17: this stays out.** The graph is a knowledge layer — it records what
  the process *is*. How often a step is skipped is measurement, and anecdotal
  frequencies recalled in an interview are soft evidence that would sit behind
  the same boundary as hard, evidenced structure and be indistinguishable from
  it. **Rejected:** numeric frequencies on steps and edges, and a weaker
  qualitative "unreliable" flag. The second is the tempting one, because the
  quote is right there in the transcript; it is still a measurement claim wearing
  a knowledge-layer costume.

## 8. Open

- N-way branch representation (see §7).
- Whether `readiness` should refuse to answer for a `Decision` carrying no
  predicate. It currently reports `automatable`, because "every element it reads
  is system-backed" is vacuously true of zero elements (task 0065). That is the
  literal reading of §6 and it is the wrong answer in the case that matters: a
  graph where extraction produced no predicates would report every decision as
  ready to automate. `validate` flags the missing predicate, so it is not silent.
  Recommended resolution: a third verdict, `unknown` — not `blocked`, which would
  imply a diagnosis it has not earned.

## 9. Resolved

- **The one-parent invariant is enforced in `validation.py`, which reports rather
  than raises** (task 0063). Matches task 0038's rule that partial graphs are
  normal. **Rejected:** enforcing it in the store, which would make an
  in-progress ingestion unrepresentable.
- **The third spatial axis is depth into the data** (2026-08-17). Reingold–Tilford
  is planar, so the tree is a *surface* and the `DataElement`/`Activity`/`Role`/
  `System` sub-graph extrudes off it. This is the first principled meaning the 3D
  view has had; before it, the spine spent the along-axis on sequence and both
  cross-axes on branching, leaving nothing for the third dimension to say.
- **3D draws the tree only** (2026-08-17). DAG entities bloom around the focused
  node rather than being drawn everywhere at once. This is what makes the planar
  tree legible, and it is why 3D node counts do not match 2D node counts.
  **Rejected:** drawing the whole graph in 3D as 2D does — it is the hairball the
  re-model exists to escape, and it contradicts the planar-tree arrangement above.
