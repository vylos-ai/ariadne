import { forceLink, forceX, forceY, forceZ } from "d3-force-3d"

import type { GraphEdge, GraphNode } from "@/client"

import { edgeKey } from "./model"

/**
 * Layout for the 3D graph: a Reingold-Tilford tree on a plane, with the data
 * DAG extruded off it (task 0068).
 *
 * **The shape, and why it is this one.** `docs/process-model.md` §1 says
 * control flow is a strict tree and data is a DAG; §9 resolves what the third
 * spatial axis is *for*. So: the tree is drawn planar, by the algorithm whose
 * whole purpose is drawing a tree in a plane, and the `DataElement` /
 * `Activity` / `Role` / `System` sub-graph hangs off that plane, one ring per
 * derivation hop. Before this, the along-axis carried sequence and *both*
 * cross-axes carried branching, which left the third dimension with nothing to
 * say -- the gold tree's forks are all two-way, so the "3D" spine measured a
 * depth spread of 7.5e-7.
 *
 * **Reingold-Tilford, not a fan.** The previous layout spread each depth's
 * members evenly around a circle of radius `BRANCH_RADIUS * sqrt(size/2)` and
 * hoped. That has no idea how wide the subtrees under those members are, so
 * whether two branches collide is a matter of luck. RT tracks the left and
 * right *contours* -- the silhouette of a subtree at every depth below it --
 * and slides each subtree against its left neighbour until they are exactly
 * `SIBLING_GAP` apart at their closest approach. Both of the properties this
 * buys are asserted in `forces.test.ts`: no overlap, and no wasted width.
 *
 * Kept free of React and three on purpose: everything here is arithmetic over
 * plain node objects, so it is testable without a canvas (CLAUDE.md names this
 * file as the standing example).
 */

/** The distance every edge wants to be, in world units. */
export const LINK_DISTANCE = 90

/** Gap between consecutive tree depths, along the process axis. */
export const LEVEL_GAP = 120

/** Minimum gap between two subtrees packed side by side, across the tree. */
export const SIBLING_GAP = 90

/** How far each derivation ring of the data DAG sits off the tree's plane. */
export const DATA_LAYER_GAP = 110

/** Radius of the ring a step's data neighbours are arranged on. */
const RING_RADIUS = 55

/**
 * The radius a unit-`nodeVal` node is drawn at in 3D, in the same world units
 * the gaps above are in.
 *
 * It is stated here, next to the layout, because the two only mean anything
 * relative to each other. `nodeRelSize` was 4 against a layout ~700 units
 * wide, which is a node a few pixels across at the fitted camera -- around the
 * ±4px probe `firstNode()` uses to establish that a node is genuinely
 * clickable, and three Playwright specs were red because of it (task 0064).
 * A radius quoted in the layout's own units is the only way to keep that
 * relationship deliberate, so `GraphScene` derives `nodeRelSize` from this
 * rather than carrying an unrelated constant of its own.
 */
export const NODE_RADIUS = 11

/**
 * `nodeRelSize` yielding `NODE_RADIUS` at `nodeVal` 1.
 *
 * `three-forcegraph` draws a node as `SphereGeometry(cbrt(val) * relSize)`, so
 * `relSize` *is* the radius at unit value. (`GraphScene` used to state the
 * relation as `cbrt(val * relSize / ((4/3) * PI))`, which is the formula for a
 * sphere of that *volume* and is not what the library does -- harmless while
 * `relSize` was 4 and only `layout().minSurfaceGap` read it, and off by a
 * factor of 500 the moment the constant was made to mean world units.)
 */
export const NODE_REL_SIZE_3D = NODE_RADIUS

/** How far apart consecutive parallel edges between one pair are bowed. */
const CURVE_STEP = 0.15

/**
 * How much each edge should bow, by `edgeKey`.
 *
 * **Curvature only earns its place where two edges would otherwise be drawn on
 * top of one another** (task 0060, the project owner's report). The scene used
 * to bow every edge in 3D by a flat 0.12; in the gold graph no node pair carries
 * more than one edge, so that curve separated nothing at all and spent its whole
 * effect bending a spine whose entire job is to read as a straight sequence.
 *
 * So: zero for the only edge between its pair, and a fan for the ones that are
 * not. The pair is *unordered* -- `a reads b` and `b writes a` overlap on
 * screen exactly as much as two edges pointing the same way -- and the fan
 * alternates sides so no member of it is left straight and hidden under the
 * others.
 */
export function edgeCurvatures(edges: GraphEdge[]): Map<string, number> {
  const pairs = new Map<string, GraphEdge[]>()
  for (const edge of edges) {
    const key = [edge.source, edge.target].sort().join("\u0000")
    if (!pairs.has(key)) pairs.set(key, [])
    pairs.get(key)?.push(edge)
  }
  const curvature = new Map<string, number>()
  for (const group of pairs.values()) {
    if (group.length === 1) {
      curvature.set(edgeKey(group[0]), 0)
      continue
    }
    group.forEach((edge, index) => {
      const magnitude = CURVE_STEP * Math.ceil((index + 1) / 2)
      curvature.set(edgeKey(edge), index % 2 ? -magnitude : magnitude)
    })
  }
  return curvature
}

type LayoutNode = GraphNode & { x?: number; y?: number; z?: number }

/** Where one tree position sits: which depth, and where across the tree. */
export type TreePlace = { depth: number; offset: number }

export type TreeLayout = {
  places: Map<string, TreePlace>
  /**
   * Ids where the one-parent / no-cycle invariant is broken.
   *
   * Reported rather than raised, which is the line `validation.py` already
   * holds: a partial graph mid-ingestion is normal (task 0038), and a view
   * that throws on one would be useless exactly when it is most needed. What
   * it may not do is *silently* mis-draw, so every breakage is named and the
   * caller decides what to say about it.
   */
  violations: string[]
}

/**
 * The silhouette of a subtree: the leftmost and rightmost offset it occupies
 * at each depth below its own root, in the subtree's own coordinates.
 */
type Contour = { left: number[]; right: number[] }

/** Merge `other`, shifted by `shift`, into `into`. Mutates `into`. */
function absorb(into: Contour, other: Contour, shift: number): void {
  for (let depth = 0; depth < other.left.length; depth += 1) {
    const left = other.left[depth] + shift
    const right = other.right[depth] + shift
    if (depth < into.left.length) {
      into.left[depth] = Math.min(into.left[depth], left)
      into.right[depth] = Math.max(into.right[depth], right)
    } else {
      into.left.push(left)
      into.right.push(right)
    }
  }
}

/**
 * How far `next` must slide right to clear `placed` everywhere they overlap.
 *
 * This is the whole of contour packing: the two silhouettes are compared depth
 * by depth, and the largest violation over all shared depths is the shift. A
 * fixed-radius fan asks only how many siblings there are, which is why it
 * collides the moment one of them has a wide subtree under it.
 */
function packingShift(placed: Contour, next: Contour): number {
  let shift = 0
  const shared = Math.min(placed.right.length, next.left.length)
  for (let depth = 0; depth < shared; depth += 1) {
    shift = Math.max(
      shift,
      placed.right[depth] - next.left[depth] + SIBLING_GAP,
    )
  }
  return shift
}

/**
 * Lay the control-flow tree out in a plane (Reingold-Tilford).
 *
 * `then` edges only: they are the tree (docs/process-model.md §3). The result
 * is one `TreePlace` per node -- every node, including those whose ancestry is
 * broken, because a graph that fails the invariant must still draw.
 *
 * There is no topological sort here and no need for one. `treeDepths` used
 * Kahn's algorithm because the old `triggers` edges formed a DAG; a tree's
 * depth is just how far down it you are.
 */
export function treeLayout(nodes: GraphNode[], edges: GraphEdge[]): TreeLayout {
  const present = new Set(nodes.map((node) => node.id))
  const parent = new Map<string, string>()
  const children = new Map<string, string[]>()
  const violations: string[] = []

  for (const edge of edges) {
    if (edge.type !== "then") continue
    if (!present.has(edge.source) || !present.has(edge.target)) continue
    const existing = parent.get(edge.target)
    if (existing !== undefined) {
      // A second parent. The first one wins so the drawing is deterministic,
      // and the breakage is reported rather than absorbed.
      if (existing !== edge.source && !violations.includes(edge.target)) {
        violations.push(edge.target)
      }
      continue
    }
    parent.set(edge.target, edge.source)
    if (!children.has(edge.source)) children.set(edge.source, [])
    children.get(edge.source)?.push(edge.target)
  }

  const places = new Map<string, TreePlace>()

  /**
   * Place `id`'s subtree in its own frame, with `id` at offset 0, and return
   * the silhouette it occupies.
   */
  const walk = (id: string, depth: number): Contour => {
    places.set(id, { depth, offset: 0 })
    // A child that is already placed is a back-edge: the tree has a cycle in
    // it, and following it would not terminate. Reported by the caller that
    // broke the cycle open; here it is simply not descended into.
    const kids = (children.get(id) ?? []).filter((kid) => !places.has(kid))
    if (!kids.length) return { left: [0], right: [0] }

    // The children's own silhouette, in their frame: depth 0 here is one
    // level below `id`.
    const below: Contour = { left: [], right: [] }
    const shifts: number[] = []
    for (const child of kids) {
      const contour = walk(child, depth + 1)
      const shift = shifts.length ? packingShift(below, contour) : 0
      shifts.push(shift)
      absorb(below, contour, shift)
    }

    // A parent is centred over its children: halfway between the first and
    // the last, which is what makes a fork read as a fork rather than as a
    // continuation with something hanging off it.
    const centre = (shifts[0] + shifts[shifts.length - 1]) / 2
    for (const [index, child] of kids.entries()) {
      shiftSubtree(child, shifts[index] - centre)
    }
    return {
      left: [0, ...below.left.map((value) => value - centre)],
      right: [0, ...below.right.map((value) => value - centre)],
    }
  }

  /** Slide a placed subtree sideways, root included. */
  const shiftSubtree = (id: string, by: number) => {
    if (by === 0) return
    const stack = [id]
    // A visited set, because a cycle's back-edge is still in `children`.
    const moved = new Set<string>()
    while (stack.length) {
      const current = stack.pop() as string
      if (moved.has(current)) continue
      moved.add(current)
      const place = places.get(current)
      if (place) place.offset += by
      stack.push(...(children.get(current) ?? []))
    }
  }

  // Roots first, then anything left over. A node that is unreachable from any
  // root sits on a cycle: it is broken out as a root of its own, in node order
  // so the drawing is deterministic, and reported.
  const forest: Contour[] = []
  const shifts: number[] = []
  const roots = nodes
    .map((node) => node.id)
    .filter((id) => !parent.has(id) || !present.has(parent.get(id) as string))
  const accumulated: Contour = { left: [], right: [] }

  const placeRoot = (id: string) => {
    const contour = walk(id, 0)
    const shift = forest.length ? packingShift(accumulated, contour) : 0
    shiftSubtree(id, shift)
    absorb(accumulated, contour, shift)
    forest.push(contour)
    shifts.push(shift)
  }

  for (const id of roots) placeRoot(id)
  for (const node of nodes) {
    if (places.has(node.id)) continue
    if (!violations.includes(node.id)) violations.push(node.id)
    placeRoot(node.id)
  }

  return { places, violations }
}

/**
 * How far along the process each node sits, as a `then` depth.
 *
 * **This is the information the view was missing.** Every step was drawn at once
 * with nothing saying which came first, so a process -- a fundamentally
 * *sequential* thing -- read as an undifferentiated cloud. The order was already
 * in the data and simply never used.
 *
 * Nodes with no depth of their own -- the DAG layer's `DataElement`, `Activity`,
 * `Role` and `System`, which sit outside the tree entirely -- take the mean of
 * their neighbours', so a role lands beside the positions it performs.
 * `Process` sits at -1, before everything: it is the tree's root, and the rare
 * views that show it want it ahead of its first step.
 */
export function treeDepths(
  nodes: GraphNode[],
  edges: GraphEdge[],
): Map<string, number> {
  const present = new Set(nodes.map((node) => node.id))
  const inTree = new Set<string>()
  for (const edge of edges) {
    if (edge.type !== "then") continue
    if (!present.has(edge.source) || !present.has(edge.target)) continue
    inTree.add(edge.source)
    inTree.add(edge.target)
  }
  const { places } = treeLayout(
    nodes.filter((node) => inTree.has(node.id)),
    edges,
  )

  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!present.has(edge.source) || !present.has(edge.target)) continue
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, [])
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, [])
    adjacency.get(edge.source)?.push(edge.target)
    adjacency.get(edge.target)?.push(edge.source)
  }

  const maxDepth = Math.max(0, ...[...places.values()].map((p) => p.depth))
  const result = new Map<string, number>()
  for (const node of nodes) {
    if (node.type === "Process") {
      result.set(node.id, -1)
      continue
    }
    const own = places.get(node.id)
    if (own !== undefined) {
      result.set(node.id, own.depth)
      continue
    }
    const neighbours = (adjacency.get(node.id) ?? [])
      .map((id) => places.get(id)?.depth)
      .filter((value): value is number => value !== undefined)
    result.set(
      node.id,
      neighbours.length
        ? neighbours.reduce((sum, n) => sum + n, 0) / neighbours.length
        : maxDepth + 1,
    )
  }
  return result
}

/**
 * A total order over the nodes, for anything that needs a list rather than a
 * layout -- the sidebar, chiefly, which must agree with the scene.
 */
export function sequenceRanks(
  nodes: GraphNode[],
  edges: GraphEdge[],
): Map<string, number> {
  const depths = treeDepths(nodes, edges)
  const ordered = [...nodes].sort(
    (a, b) =>
      (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) ||
      a.type.localeCompare(b.type) ||
      a.label.localeCompare(b.label),
  )
  return new Map(ordered.map((node, index) => [node.id, index]))
}

/**
 * How many hops off the tree each DAG node sits.
 *
 * One hop for a `DataElement` a step reads, two for the element *that* one is
 * `derived_from`, three for the `System` the chain terminates at. That number
 * is the node's ring, and the ring is what the third axis draws -- so depth on
 * screen is depth into the data, literally.
 */
export function dataRings(
  nodes: GraphNode[],
  edges: GraphEdge[],
  treeIds: Set<string>,
): Map<string, number> {
  const present = new Set(nodes.map((node) => node.id))
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!present.has(edge.source) || !present.has(edge.target)) continue
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, [])
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, [])
    adjacency.get(edge.source)?.push(edge.target)
    adjacency.get(edge.target)?.push(edge.source)
  }

  const rings = new Map<string, number>()
  let frontier = nodes.filter((node) => treeIds.has(node.id)).map((n) => n.id)
  for (const id of frontier) rings.set(id, 0)
  let ring = 1
  while (frontier.length) {
    const next: string[] = []
    for (const id of frontier) {
      for (const other of adjacency.get(id) ?? []) {
        if (rings.has(other)) continue
        rings.set(other, ring)
        next.push(other)
      }
    }
    frontier = next
    ring += 1
  }
  // Anything the tree cannot reach at all still has to go somewhere: it is
  // one ring past the furthest thing that can be reached.
  const furthest = Math.max(1, ...rings.values())
  for (const node of nodes) {
    if (!rings.has(node.id)) rings.set(node.id, furthest + 1)
  }
  return rings
}

/**
 * Where every visible node goes, as forces the simulation carries them to.
 *
 * **Placed, not simulated.** The rejected force recipes negotiated positions out
 * of competing fields, which is why the result looked arbitrary however evenly
 * it measured -- the eye reads "random" when nothing about where a node landed
 * means anything. Here each node is assigned an exact point, and the forces only
 * carry it there, so position carries information by construction.
 *
 * `forceX/Y/Z` at strength 1 rather than pinning via `fx`/`fy`/`fz`: the
 * pin-reconciliation effect in `GraphScene` clears `fx` for every node not in
 * `pinnedIds` and would undo a pin set here on its next run.
 *
 * The axes:
 *
 * - **x, along the process** -- one step per tree depth. A line is read as a
 *   sequence instantly.
 * - **y, across the tree** -- the Reingold-Tilford offset, so a fork is a fork
 *   and siblings provably do not collide.
 * - **z, into the data** -- zero for the whole tree, which is therefore a
 *   plane, and one `DATA_LAYER_GAP` per derivation hop for everything hanging
 *   off it.
 */
export function layoutForces(
  nodes: GraphNode[],
  edges: GraphEdge[],
  options: { spineIds: Set<string>; anchors: Map<string, string> },
): Record<string, unknown> {
  const tree = nodes.filter((node) => options.spineIds.has(node.id))
  const satellites = nodes.filter((node) => !options.spineIds.has(node.id))
  const { places } = treeLayout(tree, edges)
  const position = new Map<string, { x: number; y: number; z: number }>()

  const depths = [...places.values()].map((place) => place.depth)
  const offsets = [...places.values()].map((place) => place.offset)
  // Centred on the origin so the camera fit has nothing to correct for.
  const midDepth = (Math.min(...depths) + Math.max(...depths)) / 2
  const midOffset = (Math.min(...offsets) + Math.max(...offsets)) / 2

  for (const node of tree) {
    const place = places.get(node.id)
    if (!place) continue
    position.set(node.id, {
      x: (place.depth - midDepth) * LEVEL_GAP,
      y: place.offset - midOffset,
      z: 0,
    })
  }

  if (satellites.length) {
    const rings = dataRings(nodes, edges, options.spineIds)
    const groups = new Map<string, GraphNode[]>()
    for (const node of satellites) {
      // The anchor is decided by `spineGraph`, which knows which position was
      // actually clicked. Deriving it here from "the first edge to a placed
      // node" put a shared Role on top of an unrelated step, because
      // `Warehouse` belongs to two positions and `Support` to three.
      const ownerId = options.anchors.get(node.id)
      if (!ownerId || !position.has(ownerId)) continue
      if (!groups.has(ownerId)) groups.set(ownerId, [])
      groups.get(ownerId)?.push(node)
    }
    for (const [ownerId, group] of groups) {
      const centre = position.get(ownerId)
      if (!centre) continue
      // One ring of the group per hop, each on its own plane parallel to the
      // tree's. Within a ring the members are spread on a circle whose radius
      // grows with the count, so a step with twenty details reads as well as
      // one with two.
      const byRing = new Map<number, GraphNode[]>()
      for (const node of group) {
        const ring = rings.get(node.id) ?? 1
        if (!byRing.has(ring)) byRing.set(ring, [])
        byRing.get(ring)?.push(node)
      }
      for (const [ring, members] of byRing) {
        const radius = Math.max(
          RING_RADIUS,
          RING_RADIUS * Math.sqrt(members.length / 3),
        )
        members.forEach((node, index) => {
          const angle = (2 * Math.PI * index) / members.length
          position.set(node.id, {
            x: centre.x + radius * Math.cos(angle),
            y: centre.y + radius * Math.sin(angle),
            z: -ring * DATA_LAYER_GAP,
          })
        })
      }
    }
  }

  const target = (node: GraphNode, axis: "x" | "y" | "z") =>
    position.get(node.id)?.[axis] ?? 0

  return {
    // Every force that would negotiate a position is off. The placement above
    // already spaces everything; anything else only pushes nodes off it.
    charge: null,
    collide: null,
    radial: null,
    link: forceLink()
      .id((node: LayoutNode) => node.id)
      .distance(LINK_DISTANCE)
      .strength(0),
    x: forceX((node: GraphNode) => target(node, "x")).strength(1),
    y: forceY((node: GraphNode) => target(node, "y")).strength(1),
    z: forceZ((node: GraphNode) => target(node, "z")).strength(1),
  }
}
