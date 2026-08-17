import { expect, test } from "bun:test"

import type { GraphEdge, GraphNode, GraphPublic } from "@/client"

import { ELEMENT_CLASS_VARS, NODE_TYPE_VARS } from "./colors"
import { NODE_TYPE_ORDER } from "./legend"
import {
  decisionDependencies,
  edgeKey,
  scopeToProcess,
  spineGraph,
} from "./model"

/**
 * The projections, on the tree-over-DAG model (task 0064).
 *
 * The fixture is the Phase 0 gold tree in miniature -- a `Process` whose tree
 * descends by `then`, plus the DAG entities its steps touch -- because the
 * behaviours here are exactly the ones task 0063's re-model broke.
 */

const node = (id: string, type: string, label = id): GraphNode => ({
  id,
  type,
  label,
  properties: {},
  evidence_ids: [],
  is_evidence: false,
})

const edge = (type: string, source: string, target: string): GraphEdge => ({
  type,
  source,
  target,
  properties: {},
  evidence_ids: ["ev-1"],
})

/**
 * The eight node types of `docs/process-model.md` §1 -- the model spec, not the
 * frontend's own constants, which is the point of asserting against it.
 */
const MODEL_NODE_TYPES = [
  "Process",
  "Step",
  "Decision",
  "DataElement",
  "Activity",
  "Role",
  "System",
  "Evidence",
]

const TREE: { nodes: GraphNode[]; edges: GraphEdge[] } = {
  nodes: [
    node("process", "Process"),
    node("step-open", "Step"),
    node("decision", "Decision"),
    node("step-refund", "Step"),
    node("role-support", "Role"),
    node("system-erp", "System"),
    node("data-damaged", "DataElement"),
    node("activity-record", "Activity"),
    node("ev-1", "Evidence"),
    // Reachable by nothing in this process: it must stay out of scope.
    node("data-elsewhere", "DataElement"),
  ],
  edges: [
    edge("then", "process", "step-open"),
    edge("then", "step-open", "decision"),
    edge("then", "decision", "step-refund"),
    edge("performed_by", "step-open", "role-support"),
    edge("uses", "step-refund", "system-erp"),
    edge("reads", "decision", "data-damaged"),
    edge("instance_of", "step-refund", "activity-record"),
    edge("evidenced_by", "step-open", "ev-1"),
    edge("derived_from", "data-elsewhere", "data-damaged"),
  ],
}

const graph: GraphPublic = { ...TREE, counts: {} }

test("every model node type has a colour token and a legend place", () => {
  expect(Object.keys(NODE_TYPE_VARS).sort()).toEqual(
    [...MODEL_NODE_TYPES].sort(),
  )
  expect([...NODE_TYPE_ORDER].sort()).toEqual([...MODEL_NODE_TYPES].sort())
})

test("every colour token is defined in both themes", async () => {
  const css = await Bun.file(new URL("../../index.css", import.meta.url)).text()
  // The light palette lives in `:root`, the dark one in `.dark`; a token
  // missing from either leaves that node black-holed to the #888888 default.
  const blocks = [":root", ".dark"].map((selector) => {
    const start = css.indexOf(`${selector} {`)
    expect(start).toBeGreaterThan(-1)
    return css.slice(start, css.indexOf("\n}", start))
  })
  // The readiness classes are drawn from tokens too (task 0068): a decision's
  // dependencies are coloured by whether a system, a person or nothing holds
  // them, and a hardcoded palette class there would bypass dark mode exactly
  // like one anywhere else.
  for (const variable of [
    ...Object.values(NODE_TYPE_VARS),
    ...Object.values(ELEMENT_CLASS_VARS),
  ]) {
    for (const block of blocks) {
      expect(block).toContain(`${variable}:`)
    }
  }
})

test("a process scopes to its tree plus the DAG entities it touches", () => {
  const scoped = scopeToProcess(graph, "process")
  const ids = new Set(scoped.nodes.map((n) => n.id))

  // Tree ancestry, walked by `then`, is what membership is now: `part_of` is
  // gone and the tree says the same thing structurally.
  expect(ids).toContain("step-open")
  expect(ids).toContain("decision")
  expect(ids).toContain("step-refund")
  // ...plus the shared DAG entities its members touch, which is why they are
  // shared: the cross-process reach is the structure worth exposing.
  expect(scoped.sharedIds).toEqual(
    new Set(["role-support", "system-erp", "data-damaged", "activity-record"]),
  )
  // Evidence is not a shared entity, and an untouched element is not in scope.
  expect(ids).not.toContain("ev-1")
  expect(ids).not.toContain("data-elsewhere")
})

test("the spine is the tree's steps and decisions; entities bloom off it", () => {
  const bare = spineGraph(TREE, null)
  expect(bare.nodes.map((n) => n.id).sort()).toEqual([
    "decision",
    "step-open",
    "step-refund",
  ])

  const focused = spineGraph(TREE, "step-refund")
  expect(focused.anchors.get("system-erp")).toBe("step-refund")
  expect(focused.anchors.get("activity-record")).toBe("step-refund")
  // A detail of a different step is not dragged in by focusing this one.
  expect(focused.anchors.has("role-support")).toBe(false)
})

/**
 * The Phase 0 gold tree, as the graph API would hand it over.
 *
 * The store format has no `label`/`is_evidence` -- the API derives both -- so
 * they are derived here the same way rather than the fixture being copied and
 * edited, which would let the two drift.
 */
const FIXTURES = new URL(
  "../../../../backend/tests/fixtures/returned_order/",
  import.meta.url,
)

async function goldTree(): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const raw = (await Bun.file(new URL("gold_tree.json", FIXTURES)).json()) as {
    nodes: { id: string; type: string; properties?: Record<string, unknown> }[]
    edges: GraphEdge[]
  }
  return {
    nodes: raw.nodes.map((n) => ({
      ...n,
      properties: n.properties ?? {},
      label: (n.properties?.name as string) ?? n.id,
      evidence_ids: [],
      is_evidence: n.type === "Evidence",
    })),
    edges: raw.edges,
  }
}

test("a Decision drills down to exactly what readiness reports for it", async () => {
  // **The claim the whole model rests on** (docs/process-model.md §1): the
  // predicate is the only structural link between the tree and the DAG, so
  // "what does this decision depend on" has one answer. If the view and
  // `readiness.py` can disagree about it, the drill-down is showing "related
  // data" rather than "the data this decision cannot be made without".
  //
  // `decision_dependencies.json` is the one statement of that answer, hand
  // derived from the gold tree; `backend/tests/ariadne/test_readiness.py`
  // asserts the same file from the Python side. Neither implementation is
  // checked against its own expectations.
  const graph = await goldTree()
  const expected = (await Bun.file(
    new URL("decision_dependencies.json", FIXTURES),
  ).json()) as {
    decisions: {
      decision_id: string
      elements: {
        element_id: string
        element_class: string
        systems: string[]
        roles: string[]
      }[]
    }[]
  }
  expect(expected.decisions.length).toBeGreaterThan(0)

  for (const decision of expected.decisions) {
    const found = decisionDependencies(graph, decision.decision_id)
    expect(found.elements).toEqual(decision.elements)
    // Everything the drill-down draws: the elements read, whatever they are
    // derived from, and the systems and roles their chains terminate at.
    const ids = new Set(
      decision.elements.flatMap((element) => [
        element.element_id,
        ...element.systems,
        ...element.roles,
      ]),
    )
    expect([...found.closure].sort()).toEqual([...ids].sort())
  }

  // No element in the gold tree terminates at both a `System` and a `Role`,
  // so nothing above pins which of the two wins -- and getting that backwards
  // is the exact failure §6 exists to prevent: "we have this data" reported as
  // "a human has this data", or the reverse.
  const mixed = decisionDependencies(
    {
      nodes: [
        node("d", "Decision"),
        node("data", "DataElement"),
        node("role", "Role"),
        node("sys", "System"),
      ].map((n) =>
        n.id === "d"
          ? { ...n, properties: { predicate: { element: "data" } } }
          : n,
      ),
      edges: [
        edge("sourced_from", "data", "role"),
        edge("sourced_from", "data", "sys"),
      ],
    },
    "d",
  )
  expect(mixed.elements[0].element_class).toBe("system-backed")

  // ...and that is what the scene is handed, anchored on the decision itself.
  const inspection = "decision-item-passes-inspection"
  const focused = spineGraph(graph, inspection)
  expect(new Set(focused.anchors.keys())).toEqual(
    decisionDependencies(graph, inspection).closure,
  )
  for (const anchor of focused.anchors.values()) expect(anchor).toBe(inspection)
})

test.each(["model.ts", "forces.ts"])("%s is text, not binary", async (file) => {
  // `edgeKey`'s separator was two literal NUL bytes from task 0044 to 0064,
  // and `edgeCurvatures` picked up a third in 0060, so git treated both files
  // as binary and never diffed them. A byte-level assertion is the only thing
  // that catches that; the escape reads identically to the machine.
  const source = await Bun.file(new URL(`./${file}`, import.meta.url)).text()
  expect(source.includes("\u0000")).toBe(false)
  // The key still separates its fields, whatever the separator is spelled as.
  expect(edgeKey(edge("then", "a", "b"))).not.toBe(
    edgeKey(edge("then", "ab", "")),
  )
})
