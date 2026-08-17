import { expect, test } from "bun:test"

import type { GraphEdge, GraphNode } from "@/client"

import {
  DATA_LAYER_GAP,
  edgeCurvatures,
  layoutForces,
  SIBLING_GAP,
  treeLayout,
} from "./forces"
import { edgeKey } from "./model"

/**
 * Unit tests for the layout math (task 0060, re-pointed to the tree model in
 * 0064, and to Reingold-Tilford in 0068).
 *
 * `forces.ts` is kept free of React and three precisely so the recipes can be
 * checked without a canvas: every assertion here is plain arithmetic over node
 * objects, and none of it needs a browser, a WebGL context or a running stack.
 *
 * The fixture is the Phase 0 gold tree's spine -- the nine `Step`/`Decision`
 * positions and the eight `then` edges the view actually draws, transcribed
 * from `backend/tests/fixtures/returned_order/gold_tree.json` -- because the
 * defects this file guards against were all found by looking at that graph.
 * `Process` is left out: it is the tree's root and the view never puts it on
 * the spine.
 */

const node = (id: string, type: string, label: string): GraphNode => ({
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
  evidence_ids: [],
})

const GOLD_NODES: GraphNode[] = [
  node("step-open-rma", "Step", "Open RMA"),
  node("step-send-shipping-label", "Step", "Send prepaid shipping label"),
  node(
    "decision-item-passes-inspection",
    "Decision",
    "Does the returned item pass inspection?",
  ),
  node(
    "step-record-inspection-approved",
    "Step",
    "Record inspection outcome as approved",
  ),
  node(
    "step-record-inspection-denied",
    "Step",
    "Record inspection outcome as denied",
  ),
  node("decision-customer-resolution", "Decision", "Reship or refund?"),
  node("step-create-replacement-order", "Step", "Create replacement order"),
  node("step-process-refund", "Step", "Process refund"),
  node(
    "step-send-denial-notification",
    "Step",
    "Send denial notification to customer",
  ),
]

const GOLD_EDGES: GraphEdge[] = [
  edge("then", "step-open-rma", "step-send-shipping-label"),
  edge("then", "step-send-shipping-label", "decision-item-passes-inspection"),
  edge(
    "then",
    "decision-item-passes-inspection",
    "step-record-inspection-approved",
  ),
  edge(
    "then",
    "decision-item-passes-inspection",
    "step-record-inspection-denied",
  ),
  edge(
    "then",
    "step-record-inspection-approved",
    "decision-customer-resolution",
  ),
  edge("then", "decision-customer-resolution", "step-create-replacement-order"),
  edge("then", "decision-customer-resolution", "step-process-refund"),
  edge(
    "then",
    "step-record-inspection-denied",
    "step-send-denial-notification",
  ),
]

type Placement = { x: number; y: number; z: number }

/**
 * Read the placement back off the forces.
 *
 * `layoutForces` returns d3 forces, not coordinates; `forceX(...).x()` hands
 * back the accessor it was configured with, so calling it per node recovers the
 * exact point the simulation is carrying that node to.
 *
 * The axes are the model's (docs/process-model.md §9): `x` runs along the
 * process, `y` across the tree, and `z` is depth into the data -- zero for the
 * whole tree, because Reingold-Tilford is planar.
 */
function placements(
  nodes: GraphNode[],
  edges: GraphEdge[],
  options?: { spineIds?: Set<string>; anchors?: Map<string, string> },
): Map<string, Placement> {
  const forces = layoutForces(nodes, edges, {
    spineIds: options?.spineIds ?? new Set(nodes.map((n) => n.id)),
    anchors: options?.anchors ?? new Map(),
  }) as Record<
    string,
    { x?: () => unknown; y?: () => unknown; z?: () => unknown }
  >
  const accessor = (axis: "x" | "y" | "z") =>
    forces[axis][axis]?.() as (node: GraphNode) => number
  const [ax, ay, az] = [accessor("x"), accessor("y"), accessor("z")]
  return new Map(nodes.map((n) => [n.id, { x: ax(n), y: ay(n), z: az(n) }]))
}

/** `count` levels of a complete binary tree, as nodes and `then` edges. */
function binaryTree(levels: number): {
  nodes: GraphNode[]
  edges: GraphEdge[]
  leaves: string[]
} {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const leaves: string[] = []
  const build = (id: string, depth: number) => {
    nodes.push(node(id, "Step", id))
    if (depth === levels - 1) {
      leaves.push(id)
      return
    }
    for (const side of ["l", "r"]) {
      const child = `${id}${side}`
      edges.push(edge("then", id, child))
      build(child, depth + 1)
    }
  }
  build("n", 0)
  return { nodes, edges, leaves }
}

test("a lone child sits under its parent; a fork splits either side of it", () => {
  const place = placements(GOLD_NODES, GOLD_EDGES)
  const parent = place.get("step-record-inspection-denied") as Placement
  const child = place.get("step-send-denial-notification") as Placement
  const sibling = place.get("step-record-inspection-approved") as Placement

  // The regression the project owner saw in task 0060: a continuation drawn
  // off the branch it continues, so the two crossed on the way out. An only
  // child inherits its parent's cross-axis position exactly.
  expect(child.y).toBeCloseTo(parent.y, 6)
  // ...and the fork is a real fork: the two outcomes of the inspection
  // decision sit on opposite sides of the axis their parent is centred on.
  expect(Math.sign(parent.y)).toBe(-Math.sign(sibling.y))
  expect(Math.abs(parent.y - sibling.y)).toBeGreaterThanOrEqual(SIBLING_GAP)
})

test("siblings never overlap, and the tree is no wider than it needs to be", () => {
  // Four levels: sixteen positions, eight of them leaves under four different
  // grandparents. This is the case a fixed-radius fan cannot do -- the old
  // layout spread each *layer* on one circle of radius BRANCH_RADIUS *
  // sqrt(size/2), which at eight members leaves neighbours ~0.7 of a node
  // apart however deep the subtrees under them are.
  const { nodes, edges, leaves } = binaryTree(4)
  const place = placements(nodes, edges)

  const byDepth = new Map<number, number[]>()
  for (const [, p] of place) {
    if (!byDepth.has(p.x)) byDepth.set(p.x, [])
    byDepth.get(p.x)?.push(p.y)
  }
  for (const [, offsets] of byDepth) {
    const sorted = [...offsets].sort((a, b) => a - b)
    for (let i = 1; i < sorted.length; i += 1) {
      // Contour packing's guarantee: never closer than the stated gap.
      expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(
        SIBLING_GAP - 1e-9,
      )
    }
  }

  // ...and never further, either. Eight leaves packed at exactly the minimum
  // separation span seven gaps; anything wider is space the layout wasted,
  // which is the other half of what Reingold-Tilford promises.
  const leafOffsets = leaves.map((id) => (place.get(id) as Placement).y)
  expect(Math.max(...leafOffsets) - Math.min(...leafOffsets)).toBeCloseTo(
    7 * SIBLING_GAP,
    6,
  )
})

test("a parent is centred over its children", () => {
  const place = placements(GOLD_NODES, GOLD_EDGES)
  const midpoint = (ids: string[]) => {
    const offsets = ids.map((id) => (place.get(id) as Placement).y)
    return (Math.min(...offsets) + Math.max(...offsets)) / 2
  }
  for (const [parent, children] of [
    [
      "decision-item-passes-inspection",
      ["step-record-inspection-approved", "step-record-inspection-denied"],
    ],
    [
      "decision-customer-resolution",
      ["step-create-replacement-order", "step-process-refund"],
    ],
  ] as [string, string[]][]) {
    expect((place.get(parent) as Placement).y).toBeCloseTo(
      midpoint(children),
      6,
    )
  }
})

test("no then edges cross between two layers", () => {
  const place = placements(GOLD_NODES, GOLD_EDGES)
  const tree = GOLD_EDGES.filter((e) => e.type === "then")
  for (const a of tree) {
    for (const b of tree) {
      if (a === b) continue
      if (a.source === b.source || a.target === b.target) continue
      const [as, at] = [place.get(a.source), place.get(a.target)] as Placement[]
      const [bs, bt] = [place.get(b.source), place.get(b.target)] as Placement[]
      // Only edges spanning the same pair of layers can cross.
      if (as.x !== bs.x || at.x !== bt.x) continue
      const parents = as.y - bs.y
      const children = at.y - bt.y
      // Two parallel edges cross exactly when the order of their endpoints
      // swaps between the layers -- the task 0059 property, restated on the
      // cross-axis offset the planar layout actually uses.
      if (Math.abs(parents) < 1e-6 || Math.abs(children) < 1e-6) continue
      expect(Math.sign(parents)).toBe(Math.sign(children))
    }
  }
})

test("two roots are packed side by side without overlapping", () => {
  // Nothing precedes either `a` or `b`, so the graph is a forest. Each tree is
  // laid out on its own and the two are then packed, which is the same
  // contour operation siblings get.
  const nodes = [
    node("a", "Step", "A"),
    node("b", "Step", "B"),
    node("a2", "Step", "A2"),
    node("b2", "Step", "B2"),
  ]
  const edges = [edge("then", "a", "a2"), edge("then", "b", "b2")]
  const place = placements(nodes, edges)

  expect(Math.abs(place.get("a")!.y - place.get("b")!.y)).toBeCloseTo(
    SIBLING_GAP,
    6,
  )
  // Each subtree stays under its own root rather than interleaving.
  expect(place.get("a2")!.y).toBeCloseTo(place.get("a")!.y, 6)
  expect(place.get("b2")!.y).toBeCloseTo(place.get("b")!.y, 6)
})

test("the data DAG hangs off the tree's plane, one ring per derivation hop", () => {
  // The claim of docs/process-model.md §9: the tree is a surface and the data
  // sub-graph extrudes off it, so a node's *layer* is readable from its third
  // coordinate alone.
  const nodes = [
    node("s1", "Step", "Step one"),
    node("s2", "Step", "Step two"),
    node("d", "DataElement", "Inspection outcome"),
    node("d2", "DataElement", "Tags present"),
    node("sys", "System", "Returns Tracker"),
  ]
  const edges = [
    edge("then", "s1", "s2"),
    edge("reads", "s2", "d"),
    edge("derived_from", "d", "d2"),
    edge("sourced_from", "d2", "sys"),
  ]
  const place = placements(nodes, edges, {
    spineIds: new Set(["s1", "s2"]),
    anchors: new Map([
      ["d", "s2"],
      ["d2", "s2"],
      ["sys", "s2"],
    ]),
  })

  expect(place.get("s1")!.z).toBe(0)
  expect(place.get("s2")!.z).toBe(0)
  // One ring per hop away from the tree, all on the same side of the plane.
  expect(place.get("d")!.z).toBeCloseTo(-DATA_LAYER_GAP, 6)
  expect(place.get("d2")!.z).toBeCloseTo(-2 * DATA_LAYER_GAP, 6)
  expect(place.get("sys")!.z).toBeCloseTo(-3 * DATA_LAYER_GAP, 6)
})

test("a graph that is not a tree is reported, not silently mis-drawn", () => {
  // `validate` reports a second parent rather than raising, because a partial
  // graph is normal (task 0038). The layout has to hold the same line: it may
  // rely on the one-parent invariant, but a graph that breaks it must still
  // draw *and* say so, rather than quietly dropping a position.
  const nodes = [
    node("a", "Step", "A"),
    node("b", "Step", "B"),
    node("c", "Step", "C"),
    node("x", "Step", "X"),
    node("y", "Step", "Y"),
  ]
  const edges = [
    edge("then", "a", "c"),
    edge("then", "b", "c"), // two parents
    edge("then", "x", "y"),
    edge("then", "y", "x"), // a cycle
  ]
  const { places, violations } = treeLayout(nodes, edges)

  // Every position is still drawn -- and both breakages are named. The cycle
  // is broken at the first of its members in node order, which is `x`.
  expect(places.size).toBe(nodes.length)
  expect(violations).toContain("c")
  expect(violations).toContain("x")
  expect(violations).not.toContain("a")
})

test("a lone edge between a pair is not curved", () => {
  const curves = edgeCurvatures(GOLD_EDGES)
  // No pair in the gold graph carries more than one edge, so nothing bows.
  for (const value of curves.values()) expect(value).toBe(0)
  expect(curves.size).toBe(GOLD_EDGES.length)
})

test("parallel edges between one pair fan apart", () => {
  const parallel = [
    edge("then", "a", "b"),
    edge("reads", "a", "b"),
    // Direction is irrelevant: an unordered pair is what overlaps on screen.
    edge("writes", "b", "a"),
    edge("then", "b", "c"),
  ]
  const curves = edgeCurvatures(parallel)
  const fan = parallel.slice(0, 3).map((e) => curves.get(edgeKey(e)) as number)
  for (const value of fan) expect(value).not.toBe(0)
  expect(new Set(fan).size).toBe(3)
  // The lone edge is left straight.
  expect(curves.get(edgeKey(parallel[3]))).toBe(0)
})
