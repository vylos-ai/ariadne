import { forceLink, forceX, forceY, forceZ } from "d3-force-3d"

import type { GraphEdge, GraphNode } from "@/client"

/**
 * Layout forces for the 3D graph.
 *
 * **Why this file exists.** `GraphScene` configured no d3 forces at all -- no
 * `d3Force`, no `d3AlphaDecay`, no collision. The layout was d3-force-3d's stock
 * defaults (charge -30, link distance 30) and nodes were free to sit on top of
 * one another, which is the whole reason the view read as a hairball. Nothing
 * here replaces a previous choice; it configures what was never configured.
 *
 * Kept free of React and three on purpose: a force is a plain function over
 * node objects, so every recipe below is testable without a canvas.
 *
 * Not to be confused with the `forces.ts` deleted in task 0058. That file held
 * the *tuning constants* for flow mode and a −1400 charge; this one builds the
 * forces themselves and deliberately keeps charge modest -- see `CHARGE`.
 */

/** The distance every edge wants to be, in world units. */
export const LINK_DISTANCE = 90

/** Gap between two consecutive layers along the spine. */
const SPINE_SPACING = 120

/** How far a forked layer's members sit off the spine's axis. */
const BRANCH_RADIUS = 70

/** Radius of the sphere a selected node's details sit on. */
const SATELLITE_RADIUS = 55

/**
 * `sphere`: every visible node on one shell, spread evenly over its surface.
 *
 * The project owner's proposal, 2026-08-07, and the arrangement in the
 * reference image: a hollow ball of nodes with the edges crossing the interior.
 *
 * Radius scales with the square root of the node count, so the surface area per
 * node -- and therefore the apparent density -- stays constant. A sphere of five
 * and a sphere of fifty look equally readable, which is what lets the same shape
 * serve a two-step process and a fifty-step one.
 */
export function sphereRadius(count: number): number {
  return Math.max(
    LINK_DISTANCE,
    LINK_DISTANCE * Math.sqrt(count / (4 * Math.PI)),
  )
}

type LayoutNode = GraphNode & { x?: number; y?: number; z?: number }

/**
 * Scatter nodes evenly over a sphere, as a fresh starting arrangement.
 *
 * Needed when the layout recipe changes: `useSceneGraph` reuses node objects by
 * id, so a new simulation would otherwise start from the previous recipe's
 * final positions and -- with a fast alpha decay -- settle almost exactly where
 * it began. Three recipes measured *identical* radial profiles before this
 * existed.
 *
 * Positions are **written, not deleted**. Deleting `x`/`y`/`z` lets
 * `three-forcegraph` read `undefined` while it rebuilds its link geometry, one
 * frame before d3 re-seeds them, and the whole scene fills with
 * `computeBoundingSphere(): Computed radius is NaN`.
 *
 * A Fibonacci sphere rather than random: it is deterministic, so a spec and a
 * screenshot see the same starting point, and it is far more evenly spread than
 * random sampling, so the simulation starts closer to a settled state.
 */
export function seedPositions(
  nodes: { x?: number; y?: number; z?: number }[],
): void {
  const count = nodes.length
  // The radius at which `count` nodes sit about one link apart on the surface:
  // 4*pi*r^2 = count * LINK_DISTANCE^2. Seeding far outside that (the first
  // attempt used LINK_DISTANCE * sqrt(count), ~3.5x too big) leaves the layout
  // still contracting when the cooldown expires -- `hubfan` measured every node
  // frozen on the seed sphere, having never converged at all.
  const radius = LINK_DISTANCE * Math.sqrt(count / (4 * Math.PI))
  const golden = Math.PI * (1 + Math.sqrt(5))
  nodes.forEach((node, index) => {
    const phi = Math.acos(1 - (2 * (index + 0.5)) / count)
    const theta = golden * index
    node.x = radius * Math.sin(phi) * Math.cos(theta)
    node.y = radius * Math.sin(phi) * Math.sin(theta)
    node.z = radius * Math.cos(phi)
    const velocities = node as Record<string, number>
    velocities.vx = 0
    velocities.vy = 0
    velocities.vz = 0
  })
}

/**
 * `count` points spread as evenly as possible over a sphere.
 *
 * A Fibonacci lattice: each point is one golden-angle turn around the axis from
 * the last, while its height steps uniformly from pole to pole. The result has
 * no clumps, no seams and no preferred direction, and -- the property that
 * matters most here -- it is **ordered**: point `i` and point `i+1` are
 * neighbours along a single spiral that wraps the whole sphere. That spiral is
 * what lets a sequence be laid out on a sphere at all.
 *
 * `EPSILON` corrects the packing at the poles. The naive `z = 1 - 2i/count`
 * places its first and last points exactly *on* the poles, where the spiral's
 * neighbours crowd together and the even spacing visibly breaks down. Nudging
 * the endpoints inward fixes it, and the right nudge depends on `count` -- the
 * table is the standard one from the "evenly distributing points on a sphere"
 * derivation.
 */
function polarEpsilon(count: number): number {
  if (count >= 600_000) return 25
  if (count >= 400_000) return 75
  if (count >= 11_000) return 27
  if (count >= 890) return 10
  if (count >= 177) return 3.33
  if (count >= 24) return 1.33
  return 0.33
}

export function fibonacciLattice(
  count: number,
  radius: number,
): { x: number; y: number; z: number }[] {
  if (count === 1) return [{ x: 0, y: 0, z: 0 }]
  const epsilon = polarEpsilon(count)
  // The golden angle. Turning by this much each step is what makes consecutive
  // points miss each other by the largest possible margin, for any count.
  const goldenAngle = Math.PI * (1 + Math.sqrt(5))
  const points: { x: number; y: number; z: number }[] = []
  for (let index = 0; index < count; index += 1) {
    const height = 1 - (2 * (index + epsilon)) / (count - 1 + 2 * epsilon)
    const ring = Math.sqrt(Math.max(0, 1 - height * height))
    const theta = goldenAngle * index
    points.push({
      x: radius * ring * Math.cos(theta),
      y: radius * height,
      z: radius * ring * Math.sin(theta),
    })
  }
  return points
}

/**
 * How far along the process each node sits, as a `triggers` depth.
 *
 * **This is the information the view was missing.** Every step was drawn at once
 * with nothing saying which came first, so a process -- a fundamentally
 * *sequential* thing -- read as an undifferentiated cloud. The order was already
 * in the data and simply never used.
 *
 * Nodes with no depth of their own -- `Role`, `System`, `DataObject`, `Policy`,
 * which are deliberately never `part_of` a process -- take the mean of their
 * neighbours', so a role lands beside the steps it owns. `Process` sits at -1,
 * before everything, on the rare views that still show it.
 */
export function triggerDepths(
  nodes: GraphNode[],
  edges: GraphEdge[],
): Map<string, number> {
  const present = new Set(nodes.map((node) => node.id))
  const triggers = edges.filter(
    (edge) =>
      edge.type === "triggers" &&
      present.has(edge.source) &&
      present.has(edge.target),
  )

  const incoming = new Map<string, number>()
  const outgoing = new Map<string, string[]>()
  for (const node of nodes) {
    incoming.set(node.id, 0)
    outgoing.set(node.id, [])
  }
  for (const edge of triggers) {
    incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1)
    outgoing.get(edge.source)?.push(edge.target)
  }

  // Kahn's algorithm. Real process graphs contain cycles ("go back and redo the
  // inspection"), and a cycle simply leaves those nodes undepthed here -- they
  // fall through to the neighbour-average pass below rather than deadlocking,
  // which is the behaviour a knowledge graph needs.
  const depth = new Map<string, number>()
  const queue = triggers.length
    ? nodes
        .filter(
          (node) =>
            incoming.get(node.id) === 0 &&
            (outgoing.get(node.id)?.length ?? 0) > 0,
        )
        .map((node) => node.id)
    : []
  for (const id of queue) depth.set(id, 0)
  while (queue.length) {
    const id = queue.shift() as string
    for (const next of outgoing.get(id) ?? []) {
      const remaining = (incoming.get(next) ?? 0) - 1
      incoming.set(next, remaining)
      depth.set(next, Math.max(depth.get(next) ?? 0, (depth.get(id) ?? 0) + 1))
      if (remaining === 0) queue.push(next)
    }
  }

  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!present.has(edge.source) || !present.has(edge.target)) continue
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, [])
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, [])
    adjacency.get(edge.source)?.push(edge.target)
    adjacency.get(edge.target)?.push(edge.source)
  }

  const maxDepth = Math.max(0, ...depth.values())
  const result = new Map<string, number>()
  for (const node of nodes) {
    if (node.type === "Process") {
      result.set(node.id, -1)
      continue
    }
    const own = depth.get(node.id)
    if (own !== undefined) {
      result.set(node.id, own)
      continue
    }
    const neighbours = (adjacency.get(node.id) ?? [])
      .map((id) => depth.get(id))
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
  const depths = triggerDepths(nodes, edges)
  const ordered = [...nodes].sort(
    (a, b) =>
      (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) ||
      a.type.localeCompare(b.type) ||
      a.label.localeCompare(b.label),
  )
  return new Map(ordered.map((node, index) => [node.id, index]))
}

/** A node's place on the linear spine: which layer, and where within it. */
export type SpinePlace = {
  /** Topological depth along `triggers`. The position *along* the line. */
  depth: number
  /** Which of this layer's members it is, and how many there are. */
  index: number
  size: number
}

/**
 * Group the spine into layers by `triggers` depth.
 *
 * The difference from `sequenceRanks`, which flattens everything to one total
 * order: a total order has to put the three branches after "Record inspection
 * decision" one after another, which says they happen in sequence. They do not
 * -- they are three alternative futures. Keeping the depth lets the layout place
 * the branch *across* the line instead of along it, so a fork looks like a fork.
 *
 * Nodes with no depth of their own take the rounded mean of their neighbours',
 * the same rule `sequenceRanks` uses, so an exception hanging off a step shares
 * that step's layer rather than inventing one past the end.
 */
export function spineLayers(
  nodes: GraphNode[],
  edges: GraphEdge[],
): Map<string, SpinePlace> {
  const depths = triggerDepths(nodes, edges)
  const ranks = sequenceRanks(nodes, edges)
  const layers = new Map<number, string[]>()
  for (const node of [...nodes].sort(
    (a, b) => (ranks.get(a.id) ?? 0) - (ranks.get(b.id) ?? 0),
  )) {
    // Round, so a shared node that borrowed a fractional mean depth joins a real
    // layer instead of forming one of its own between two steps.
    const depth = Math.round(depths.get(node.id) ?? 0)
    if (!layers.has(depth)) layers.set(depth, [])
    layers.get(depth)?.push(node.id)
  }

  const places = new Map<string, SpinePlace>()
  for (const [depth, members] of layers) {
    members.forEach((id, index) => {
      places.set(id, { depth, index, size: members.length })
    })
  }
  return places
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
 * **The shape: a line that blooms.** (Task 0059, the project owner's call, after
 * a full sphere proved to have poor information density at this size.)
 *
 * - The **spine runs along one axis**, one layer per `triggers` depth. A line is
 *   read as a sequence instantly; a spiral on a sphere has to be decoded first,
 *   and at ten nodes there were never enough points for the shell to read as a
 *   surface at all.
 * - Where the process **branches**, the nodes sharing a depth fan out on a small
 *   circle *across* the line rather than queuing along it. The gold graph forks
 *   three ways after "Record inspection decision"; placing those one after
 *   another would say they happen in sequence, which is false.
 * - **Only the level below is spherical**: selecting a step arranges its details
 *   on a Fibonacci sphere centred on it. That is where a sphere earns its place
 *   -- an unordered set of attachments, where every direction is equivalent and
 *   the third dimension buys real room.
 */
export function layoutForces(
  nodes: GraphNode[],
  edges: GraphEdge[],
  options: { spineIds: Set<string>; anchors: Map<string, string> },
): Record<string, unknown> {
  const spine = nodes.filter((node) => options.spineIds.has(node.id))
  const satellites = nodes.filter((node) => !options.spineIds.has(node.id))
  const places = spineLayers(spine, edges)
  const position = new Map<string, { x: number; y: number; z: number }>()

  const depths = [...new Set([...places.values()].map((p) => p.depth))].sort(
    (a, b) => a - b,
  )
  const first = depths[0] ?? 0
  const span = (depths[depths.length - 1] ?? 0) - first

  // **Angles are inherited, not assigned by index** (task 0059, the owner's
  // report that "the last leaf nodes cross").
  //
  // Spacing a layer's members evenly by their position in the node list ignores
  // which branch each one continues. The two exceptions ended up swapped --
  // "Manual reship" placed above while its parent "Create replacement order" sat
  // below -- so their edges crossed on the way out. Taking each node's angle
  // from its `triggers` predecessors keeps a branch on the side it started, and
  // sorting the layer by that angle before spacing preserves the relative order,
  // which is what actually removes the crossings.
  const predecessors = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.type !== "triggers") continue
    if (!predecessors.has(edge.target)) predecessors.set(edge.target, [])
    predecessors.get(edge.target)?.push(edge.source)
  }

  const angleOf = new Map<string, number>()
  const byDepth = new Map<number, string[]>()
  for (const [id, place] of places) {
    if (!byDepth.has(place.depth)) byDepth.set(place.depth, [])
    byDepth.get(place.depth)?.push(id)
  }

  for (const depth of depths) {
    const members = (byDepth.get(depth) ?? []).slice()
    if (members.length === 1) {
      angleOf.set(members[0], 0)
      continue
    }
    const preferred = new Map<string, number>()
    members.forEach((id, index) => {
      const parents = (predecessors.get(id) ?? [])
        .map((parent) => angleOf.get(parent))
        .filter((value): value is number => value !== undefined)
      if (parents.length) {
        // Circular mean: averaging 350 and 10 must give 0, not 180.
        const x = parents.reduce((sum, a) => sum + Math.cos(a), 0)
        const y = parents.reduce((sum, a) => sum + Math.sin(a), 0)
        preferred.set(id, Math.atan2(y, x))
      } else {
        preferred.set(id, (2 * Math.PI * index) / members.length)
      }
    })
    members.sort((a, b) => (preferred.get(a) ?? 0) - (preferred.get(b) ?? 0))
    // Evenly spaced from the first member's preference, in the sorted order:
    // even spacing keeps the layer readable, the order keeps edges untangled.
    const start = preferred.get(members[0]) ?? 0
    members.forEach((id, index) => {
      angleOf.set(id, start + (2 * Math.PI * index) / members.length)
    })
  }

  for (const node of spine) {
    const place = places.get(node.id)
    if (!place) continue
    // Centred on the origin so the camera fit has nothing to correct for.
    const along = (place.depth - first - span / 2) * SPINE_SPACING
    if (place.size === 1) {
      position.set(node.id, { x: along, y: 0, z: 0 })
      continue
    }
    const angle = angleOf.get(node.id) ?? 0
    const spread = BRANCH_RADIUS * Math.min(2, Math.sqrt(place.size / 2))
    position.set(node.id, {
      x: along,
      y: spread * Math.cos(angle),
      z: spread * Math.sin(angle),
    })
  }

  if (satellites.length) {
    const groups = new Map<string, GraphNode[]>()
    for (const node of satellites) {
      // The anchor is decided by `spineGraph`, which knows which step was
      // actually clicked. Deriving it here from "the first edge to a placed
      // node" put a shared Role on top of an unrelated step, because `Warehouse`
      // belongs to two steps and `Support` to three.
      const ownerId = options.anchors.get(node.id)
      if (!ownerId || !position.has(ownerId)) continue
      if (!groups.has(ownerId)) groups.set(ownerId, [])
      groups.get(ownerId)?.push(node)
    }
    for (const [ownerId, group] of groups) {
      const centre = position.get(ownerId)
      if (!centre) continue
      // Radius grows with the count so a step with twenty details is as legible
      // as one with two -- the same constant-density rule the spine uses.
      const radius = Math.max(
        SATELLITE_RADIUS,
        SATELLITE_RADIUS * Math.sqrt(group.length / 3),
      )
      const local = fibonacciLattice(group.length, radius)
      group.forEach((node, index) => {
        position.set(node.id, {
          x: centre.x + local[index].x,
          y: centre.y + local[index].y,
          z: centre.z + local[index].z,
        })
      })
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
