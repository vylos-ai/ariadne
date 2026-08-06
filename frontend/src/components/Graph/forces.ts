import type { GraphEdge, GraphNode } from "@/client"

/**
 * The force layout's configuration (task 0054).
 *
 * Before this file there was none: `GraphScene` handed `r3f-forcegraph` no
 * `d3Force`, no link distance and no charge, so the picture was d3-force's
 * stock defaults -- which are tuned for unlabelled dots, not for `nodeRelSize`
 * spheres carrying text. Nothing stopped two nodes occupying the same point,
 * and the default link distance of 30 is shorter than a single label is wide.
 *
 * Everything here is a pure function of the graph. It runs *inside* the
 * simulation d3-force-3d already provides -- a `LayoutForce` is exactly the
 * interface that library calls -- so no layout dependency is added and none is
 * imported: `collide` and `cluster` below are the two forces the stock set
 * lacks, written out rather than pulled in.
 */

/**
 * A d3-force-3d force: called once per tick with the current alpha, and
 * `initialize`d whenever the simulation's node set or dimensionality changes.
 */
export type LayoutNode = {
  x?: number
  y?: number
  z?: number
  vx?: number
  vy?: number
  vz?: number
}

export type LayoutForce = ((alpha: number) => void) & {
  initialize?: (
    nodes: LayoutNode[],
    random?: () => number,
    nDim?: number,
  ) => void
}

/**
 * The renderer's node-radius unit, and the expression it is used in.
 *
 * `three-forcegraph` draws a node as a sphere of `cbrt(nodeVal) * nodeRelSize`
 * (its `forcegraph-kapsule` does exactly this). The expression lives here so
 * the collision radius below is derived from the size that is actually drawn
 * rather than from a second, drifting guess.
 *
 * **Both numbers went up with the link distance, and had to.** In 2D every
 * part of the picture is in world units, so spacing the graph out and leaving
 * the nodes at 4 is not "more room" -- the camera simply fits a bigger graph
 * and every node draws smaller. It got small enough to be awkward to click,
 * which is the honest test of the ratio. What matters is node size *relative
 * to* the spacing around it, and these keep that ratio slightly more generous
 * than the stock layout had it.
 *
 * 3D stays smaller than 2D because its node scale also carries degree
 * (task 0050): a hub's `nodeVal` is several times a leaf's before the radius
 * is taken, so the same unit produces a much bigger sphere.
 */
export const NODE_REL_SIZE_2D = 10
export const NODE_REL_SIZE_3D = 6

export function nodeRadius(value: number, relSize: number): number {
  return Math.cbrt(Math.max(value, 0.01)) * relSize
}

/**
 * **The link distance, and why it is this large.**
 *
 * The default is 30, against a default node radius of 4 -- so about 3.7 node
 * diameters of clear space between two centres, which is why an unconfigured
 * force-graph reads as a knot of touching dots. That ratio is the wrong thing
 * to hold constant here, because our nodes are not dots: every one of them
 * carries a label.
 *
 * So the distance is sized against the *label*, which is the widest thing a
 * node draws. In 2D a label is a world-space sprite 6 units tall, and
 * `shortLabel` caps text at 34 characters -- about 12 times the sprite height
 * at our font, so roughly 72 world units wide for the longest labels and
 * around half that for a typical one. `LINK_DISTANCE_2D` is that typical
 * width: neighbours end up about one label apart, which is the point at which
 * the text stops colliding without the graph becoming so sparse that an edge
 * is hard to follow across it.
 *
 * 3D is shorter on purpose. Labels there are drawn at a constant *pixel* size
 * and decluttered (task 0053), so they no longer set the spacing; what does is
 * the node spheres, which are degree-scaled and therefore bigger, and the
 * third dimension, which already separates things the projection would
 * otherwise stack. Using the 2D number in 3D just pushes the camera further
 * out and shrinks everything.
 */
export const LINK_DISTANCE_2D = 46
export const LINK_DISTANCE_3D = 34

/**
 * **The charge, and why it is this strong.**
 *
 * Stock is -30 in 2D and -60 in 3D. That is far too weak once the link
 * distance above is in play: link and charge are antagonists, and a spring
 * pulling towards 46 units against a repulsion tuned for 30 collapses the
 * graph back onto itself -- link distance alone does nothing.
 *
 * The rule of thumb these follow is that charge should be roughly the square
 * of the link distance in magnitude, which is the scale at which a node's
 * repulsion is still meaningful at one link's remove and negligible at three.
 * Signs are negative because this is repulsion.
 *
 * `CHARGE_DISTANCE_MAX` caps how far a node's repulsion reaches, at about four
 * link lengths. Two reasons, and the second is the one that matters: it keeps
 * the graph from inflating without bound as node count grows (the sum of n
 * repulsions grows with n, the link forces holding it together do not), and it
 * lets the Barnes-Hut approximation prune, which is what keeps the 1200-node
 * case settling inside its cooldown.
 */
export const CHARGE_STRENGTH_2D = -1400
export const CHARGE_STRENGTH_3D = -900
export const CHARGE_DISTANCE_MAX_2D = LINK_DISTANCE_2D * 4
export const CHARGE_DISTANCE_MAX_3D = LINK_DISTANCE_3D * 4

/**
 * **Charge in flow mode is much weaker, and that is the whole trick.**
 *
 * In flow mode one axis is *fixed* by the layering, so charge can only act on
 * the other one. At the strength above it therefore does not spread the graph,
 * it inflates it sideways: the free axis grows without limit while the layered
 * axis stays exactly as wide as the layers make it, and a left-to-right
 * process comes out as a tall narrow column. That was the first attempt at
 * this and it is why it did not read as a flow.
 *
 * Weak charge here is not a compromise. Separation within a layer is what
 * `collideForce` is for, and it does that job exactly, at the radius the nodes
 * actually draw; charge's remaining job is only to keep unlinked nodes from
 * sitting on the same line, which needs very little.
 *
 * 3D is the exception and is much stronger than 2D, which looks backwards
 * until you count axes: in 3D the *two* remaining axes share whatever charge
 * produces, so the same strength gives each of them a cross-section about half
 * as wide. At the 2D value the ribbon came out 90 units across against 600
 * long, and the nodes projected close enough together that only 9 of 22 labels
 * survived. This is measurably better (11 of 22) and still the weakest part of
 * the view -- see `FLOW_FIT_DIRECTION` in `camera.ts`.
 */
export const CHARGE_STRENGTH_FLOW_2D = -180
export const CHARGE_STRENGTH_FLOW_3D = -520

/**
 * How far apart the flow layout puts two consecutive layers.
 *
 * **This must be set, not defaulted.** `three-forcegraph` computes it as
 * `nodeCount / maxDepth * 2` when it is left null -- a heuristic with no
 * knowledge of the link distance or the node size, which happens to be about
 * right against d3-force's stock defaults and is wildly wrong against anything
 * else. On the 25-node gold graph it works out at roughly 11 world units per
 * layer, against a link distance of 46 and nodes 20 units across: the layers
 * land on top of each other.
 *
 * Sized instead from the link distance, so it is harmonised with the rest of
 * the layout for the same reason everything else here is. Wider than one link
 * because a layer boundary has to clear a node *and* its label, and because
 * the layered axis should visibly dominate the free one -- reading as a
 * sequence is the entire point of the mode.
 */
export const DAG_LEVEL_DISTANCE_2D = LINK_DISTANCE_2D * 2.6
export const DAG_LEVEL_DISTANCE_3D = LINK_DISTANCE_3D * 2.6

/**
 * Clear space kept around a node's drawn sphere, in world units.
 *
 * Not zero: two spheres exactly touching still read as one blob, and the
 * selection ring and the label anchor both sit just outside the surface. This
 * is deliberately a constant rather than a fraction of the radius -- the gap
 * that reads as "separate" is an absolute distance on screen, not something
 * that should grow with the node it surrounds.
 */
export const COLLIDE_PADDING = 6

/**
 * Stop two nodes from occupying the same space.
 *
 * The single most visible fix in task 0054: d3-force's stock set has no
 * collision force at all, so overlap was not a tuning failure but an absence.
 *
 * Written here rather than imported so no dependency is added. The algorithm
 * is the standard one -- predict each node's next position, find pairs closer
 * than the sum of their radii, and push them apart along the line between
 * them, sharing the correction by squared radius so a hub is not shoved around
 * by the leaves hanging off it. The broad phase is a uniform grid sized to the
 * largest radius, which makes the pass linear in node count; an all-pairs scan
 * would be fine for the 25-node case and hopeless for the 1200-node one.
 *
 * `radiusOf` is called every tick rather than cached at `initialize`, because
 * it is the only way the force can follow a graph whose node sizes depend on
 * live state -- but see `GraphScene`'s `layoutVal`: what it is deliberately
 * *not* allowed to follow is the selection, because reflowing the graph when
 * you click something is worse than a moment of overlap.
 */
export function collideForce(
  radiusOf: (node: LayoutNode) => number,
  options: { strength?: number; iterations?: number } = {},
): LayoutForce {
  const { strength = 0.9, iterations = 2 } = options
  let nodes: LayoutNode[] = []
  let dims = 3
  const radii: number[] = []

  const jiggle = () => (Math.random() - 0.5) * 1e-6

  const force = ((_alpha: number) => {
    const count = nodes.length
    if (count < 2) return

    let cell = 1
    for (let i = 0; i < count; i += 1) {
      radii[i] = radiusOf(nodes[i])
      if (radii[i] * 2 > cell) cell = radii[i] * 2
    }
    radii.length = count
    const spatial = dims > 2

    for (let pass = 0; pass < iterations; pass += 1) {
      const buckets = new Map<string, number[]>()
      for (let i = 0; i < count; i += 1) {
        const node = nodes[i]
        const key = `${Math.floor(((node.x ?? 0) + (node.vx ?? 0)) / cell)},${Math.floor(((node.y ?? 0) + (node.vy ?? 0)) / cell)},${spatial ? Math.floor(((node.z ?? 0) + (node.vz ?? 0)) / cell) : 0}`
        const bucket = buckets.get(key)
        if (bucket) bucket.push(i)
        else buckets.set(key, [i])
      }

      for (let i = 0; i < count; i += 1) {
        const a = nodes[i]
        const cx = Math.floor(((a.x ?? 0) + (a.vx ?? 0)) / cell)
        const cy = Math.floor(((a.y ?? 0) + (a.vy ?? 0)) / cell)
        const cz = spatial ? Math.floor(((a.z ?? 0) + (a.vz ?? 0)) / cell) : 0
        for (let ox = -1; ox <= 1; ox += 1) {
          for (let oy = -1; oy <= 1; oy += 1) {
            for (let oz = spatial ? -1 : 0; oz <= (spatial ? 1 : 0); oz += 1) {
              const bucket = buckets.get(`${cx + ox},${cy + oy},${cz + oz}`)
              if (!bucket) continue
              for (const j of bucket) {
                // Each pair once: the grid visits both members of it.
                if (j <= i) continue
                separate(i, j)
              }
            }
          }
        }
      }
    }

    function separate(i: number, j: number) {
      const a = nodes[i]
      const b = nodes[j]
      let dx = (b.x ?? 0) + (b.vx ?? 0) - ((a.x ?? 0) + (a.vx ?? 0))
      let dy = (b.y ?? 0) + (b.vy ?? 0) - ((a.y ?? 0) + (a.vy ?? 0))
      let dz = spatial
        ? (b.z ?? 0) + (b.vz ?? 0) - ((a.z ?? 0) + (a.vz ?? 0))
        : 0
      const wanted = radii[i] + radii[j]
      let squared = dx * dx + dy * dy + dz * dz
      if (squared >= wanted * wanted) return
      if (squared === 0) {
        // Exactly coincident: any direction will do, but it must not be the
        // same one every time or the pair stays welded together.
        dx = jiggle()
        dy = jiggle()
        dz = spatial ? jiggle() : 0
        squared = dx * dx + dy * dy + dz * dz
      }
      const distance = Math.sqrt(squared)
      const push = ((wanted - distance) / distance) * strength
      // Share by squared radius, so the bigger node gives less ground.
      const ai = radii[i] * radii[i]
      const bj = radii[j] * radii[j]
      const share = bj / (ai + bj)
      a.vx = (a.vx ?? 0) - dx * push * share
      a.vy = (a.vy ?? 0) - dy * push * share
      b.vx = (b.vx ?? 0) + dx * push * (1 - share)
      b.vy = (b.vy ?? 0) + dy * push * (1 - share)
      if (!spatial) return
      a.vz = (a.vz ?? 0) - dz * push * share
      b.vz = (b.vz ?? 0) + dz * push * (1 - share)
    }
  }) as LayoutForce

  force.initialize = (nextNodes, _random, nDim) => {
    nodes = nextNodes
    dims = nDim ?? 3
  }

  return force
}

export type Anchor = { x: number; y: number; z: number }

/**
 * Pull each node towards its process's anchor point.
 *
 * This is what makes many processes read as islands rather than one hairball
 * (task 0054, and the structure CLAUDE.md says the graph exists to expose):
 * each `Process` gets a reserved patch of space, its members are drawn to it,
 * and a `Role`/`System`/`DataObject` shared by two processes gets no anchor at
 * all -- so it is left to be pulled *between* the islands by its own links,
 * which is precisely the cross-process reach worth seeing.
 *
 * The pull is scaled by alpha, so it shapes the layout while it is hot and
 * fades out as it cools -- it biases where an island forms, it does not
 * override the local structure inside one.
 *
 * `frozenAxis` exists for flow mode: there the layer axis is owned by the DAG
 * layout and a cluster force must not fight it.
 */
export function clusterForce(
  anchors: Map<string, Anchor>,
  idOf: (node: LayoutNode) => string,
  options: { strength?: number; frozenAxis?: "x" | "y" | "z" } = {},
): LayoutForce {
  const { strength = 0.12, frozenAxis } = options
  let nodes: LayoutNode[] = []
  let dims = 3

  const force = ((alpha: number) => {
    const pull = strength * alpha
    for (const node of nodes) {
      const anchor = anchors.get(idOf(node))
      if (!anchor) continue
      if (frozenAxis !== "x") {
        node.vx = (node.vx ?? 0) + (anchor.x - (node.x ?? 0)) * pull
      }
      if (frozenAxis !== "y") {
        node.vy = (node.vy ?? 0) + (anchor.y - (node.y ?? 0)) * pull
      }
      if (dims > 2 && frozenAxis !== "z") {
        node.vz = (node.vz ?? 0) + (anchor.z - (node.z ?? 0)) * pull
      }
    }
  }) as LayoutForce

  force.initialize = (nextNodes, _random, nDim) => {
    nodes = nextNodes
    dims = nDim ?? 3
  }

  return force
}

/**
 * Where each node's process island sits, keyed by node id.
 *
 * Membership comes from `part_of`, the edge CLAUDE.md defines for exactly this
 * ("`part_of` scopes a `ProcessStep`/`Decision`/`Exception` to a `Process`").
 * A node that is `part_of` more than one process gets **no** anchor: it
 * genuinely belongs to both, and pretending otherwise by picking the first
 * would hide the thing worth seeing.
 *
 * Empty below two processes, so the single-process case -- the Phase 0 gold
 * graph -- is untouched by this force rather than being gently squashed
 * towards a lone anchor that is only the centre by another name.
 */
export function processAnchors(
  nodes: GraphNode[],
  edges: GraphEdge[],
  options: { is3d: boolean; linkDistance: number },
): Map<string, Anchor> {
  const anchors = new Map<string, Anchor>()
  const processIds = nodes
    .filter((node) => node.type === "Process")
    .map((node) => node.id)
    .sort()
  if (processIds.length < 2) return anchors

  const known = new Set(processIds)
  const memberships = new Map<string, Set<string>>()
  for (const edge of edges) {
    if (edge.type !== "part_of" || !known.has(edge.target)) continue
    const found = memberships.get(edge.source)
    if (found) found.add(edge.target)
    else memberships.set(edge.source, new Set([edge.target]))
  }

  const sizes = new Map<string, number>(processIds.map((id) => [id, 1]))
  for (const [, targets] of memberships) {
    if (targets.size !== 1) continue
    const [only] = targets
    sizes.set(only, (sizes.get(only) ?? 0) + 1)
  }

  // How wide one island wants to be: a force layout of n nodes at a given link
  // distance settles into roughly a disc of that radius, so the ring the
  // islands sit on has to be big enough to seat all of them side by side.
  const widest = Math.max(
    ...processIds.map((id) => Math.sqrt(sizes.get(id) ?? 1)),
  )
  const island = options.linkDistance * widest * 2.2
  const radius = (island * processIds.length) / (2 * Math.PI)

  const points = processIds.map((id, index) => {
    const turn = (2 * Math.PI * index) / processIds.length
    // 3D lifts alternate processes out of the plane so the ring is a ring in
    // space rather than a disc seen edge-on from a three-quarter camera.
    const lift = options.is3d
      ? radius * 0.5 * Math.sin((index * Math.PI * 2) / 3)
      : 0
    return [
      id,
      {
        x: Math.cos(turn) * radius,
        y: Math.sin(turn) * radius,
        z: lift,
      },
    ] as const
  })
  const byProcess = new Map<string, Anchor>(points)

  for (const id of processIds) {
    const anchor = byProcess.get(id)
    if (anchor) anchors.set(id, anchor)
  }
  for (const [nodeId, targets] of memberships) {
    if (targets.size !== 1 || known.has(nodeId)) continue
    const [only] = targets
    const anchor = byProcess.get(only)
    if (anchor) anchors.set(nodeId, anchor)
  }
  return anchors
}

/**
 * **The rule for which node types get a layer in flow mode** (task 0054).
 *
 * A layer answers "how far along the process is this?". Only the types that
 * are `part_of` a `Process` can answer it: a `ProcessStep`, a `Decision`, an
 * `Exception`. Everything else is deliberately excluded and left to the force
 * layout, which puts it beside whatever it attaches to:
 *
 * - `Role`, `System`, `DataObject`, `Policy` are shared *across* processes
 *   (CLAUDE.md is explicit that they are never `part_of` anything). A role
 *   that appears at step 2 of one process and step 9 of another has no single
 *   position in a flow, and forcing one would assert something untrue.
 * - `Evidence` is provenance, not an activity. It hangs off whatever it
 *   grounds.
 * - `Process` is the container the flow happens *inside*, not a station along
 *   it. Every step points at it, so a DAG would file it as the last layer --
 *   drawing the process itself as the final step of itself.
 *
 * Excluded nodes still *relay* depth: `three-forcegraph`'s DAG walk passes
 * through a filtered-out node without adding a level, so two steps joined via
 * a shared `DataObject` still land on consecutive layers.
 */
export const FLOW_TYPES = new Set(["ProcessStep", "Decision", "Exception"])

export function isFlowNode(node: { type: string }): boolean {
  return FLOW_TYPES.has(node.type)
}
