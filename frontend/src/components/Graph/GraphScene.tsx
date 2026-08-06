import { Canvas, useFrame, useThree } from "@react-three/fiber"
import R3fForceGraph, { type GraphMethods } from "r3f-forcegraph"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { type Fog, type Object3D, type Sprite, Vector2, Vector3 } from "three"

import type { GraphEdge, GraphNode } from "@/client"
import {
  applyZoom,
  type Bbox,
  depthOf,
  dragDelta,
  type FitPoint,
  FOV,
  fitCamera,
  fitDirection,
  type GraphMode,
  introPose,
  labelHeightPx,
  makeRig,
  orbitCamera,
  panCamera,
  screenLabelScale,
  zoomBy,
} from "./camera"
import type { GraphPalette } from "./colors"
import {
  CHARGE_DISTANCE_MAX_2D,
  CHARGE_DISTANCE_MAX_3D,
  CHARGE_STRENGTH_2D,
  CHARGE_STRENGTH_3D,
  CHARGE_STRENGTH_FLOW_2D,
  CHARGE_STRENGTH_FLOW_3D,
  COLLIDE_PADDING,
  clusterForce,
  collideForce,
  DAG_LEVEL_DISTANCE_2D,
  DAG_LEVEL_DISTANCE_3D,
  isFlowNode,
  LINK_DISTANCE_2D,
  LINK_DISTANCE_3D,
  NODE_REL_SIZE_2D,
  NODE_REL_SIZE_3D,
  nodeRadius,
  processAnchors,
} from "./forces"
import {
  LABEL_INK_INSET,
  labelAspect,
  makeLabelSprite,
  shortLabel,
} from "./labels"
import { edgeKey, type Neighborhood } from "./model"

/**
 * The graph scene. We own the canvas, camera, lighting, materials and
 * interaction; `r3f-forcegraph`'s only job is turning a force layout into
 * meshes (task 0043's Decision). That is why the camera controls below are
 * hand-written rather than inherited from an all-in-one renderer -- and why
 * swapping in `react-force-graph` would undo the point of the choice.
 *
 * 2D and 3D are one component with a `mode` prop, not two (task 0050). The
 * layout difference really is one line (`numDimensions`) plus a camera type;
 * everything hand-written against the orthographic camera -- zoom, pan, drag,
 * fit, hit-testing -- lives in `camera.ts` behind mode-aware functions instead
 * of being written twice. Forking this file would leave exactly that shared
 * interaction logic to rot.
 */

/** Above this many nodes, per-node text stops being readable anyway. */
const LABEL_LIMIT = 250
/** Pointer travel (px) past which a press is a drag, not a click. */
const DRAG_SLOP = 3
/** Duration of the 3D opening camera move. Skipped under reduced motion. */
const INTRO_MS = 1400

/**
 * **Decision (task 0053): a 3D label's size means nothing, deliberately.**
 *
 * Every label is drawn at exactly `LABEL_PX` pixels tall, whatever its node's
 * degree, type, selection state or distance from the camera. Before this the
 * size was whatever perspective made it, which read as emphasis and encoded
 * only proximity -- a viewer's eye went to the nearest node rather than the
 * one that mattered.
 *
 * The alternative considered was to let size carry *something* real, degree
 * being the obvious candidate. It was rejected because 3D node scale already
 * encodes degree (task 0050, see `nodeVal`). Two visual channels for one
 * quantity is redundant at best; two channels for two different quantities, in
 * the same picture, at the same time, is unreadable. Size means one thing in
 * this view and it is the node, not the text.
 *
 * What emphasis 3D labels do carry is carried elsewhere: colour (a dimmed
 * label is outside the current selection) and *presence* -- which label wins a
 * collision is decided by `labelRank` below.
 */
const LABEL_PX = 20
/** Clearance kept between two drawn labels, in pixels. */
const LABEL_GAP = 3

/**
 * The height of a 2D label, in world units (task 0054).
 *
 * 2D labels are world-space sprites, so this is not a pixel size -- what it
 * draws at depends on the fit, which depends on how far apart the layout put
 * the nodes. It was 6 against a layout that packed nodes 14 units apart, which
 * fitted to around 40 pixels of text per node: several labels' worth of ink in
 * the space of one, which is a good part of what "the 2D view reads as messy"
 * was.
 *
 * The number follows the same harmonisation the link distance does. A label at
 * height `h` is roughly `5h` wide at typical text, and the tuned layout settles
 * neighbours about 66 world units apart, so `5h < 66` is the condition for two
 * neighbouring labels not to touch. 12 sits just inside it -- deliberately as
 * large as that allows rather than as small as possible, because 2D has no
 * declutter pass and every label is always drawn.
 */
const LABEL_WORLD_HEIGHT = 12

/**
 * Which layout arranges the graph (task 0054).
 *
 * `force` is d3-force, tuned in `forces.ts`. `flow` layers the process along
 * one axis with `force-graph`'s own `dagMode`, which is the honest answer to
 * "harmonise the edge angles" -- angles are not a parameter of a force layout,
 * they are an outcome of one. It is a *choice alongside* force, never a
 * replacement: a flow reading is right for a single directional process and
 * wrong for a landscape of shared roles and systems.
 */
export type GraphLayout = "force" | "flow"

/**
 * Which nodes the DAG layering applies to. Module-level because
 * `three-forcegraph` compares this prop by identity and re-runs the whole
 * layout when it changes.
 */
const dagNodeFilter = (node: SceneNode) => isFlowNode(node)

/** `dagMode` for a left-to-right flow. See `forces.ts` for the layering rule. */
const FLOW_DAG_MODE = "lr" as const

export type SceneNode = GraphNode & {
  x?: number
  y?: number
  z?: number
  fx?: number
  fy?: number
  fz?: number
}

type SceneLink = {
  key: string
  type: string
  source: string | SceneNode
  target: string | SceneNode
}

type ThreeGraphObject = Object3D & {
  __graphObjType?: "node" | "link"
  __data?: unknown
}

/**
 * Read-only introspection for the Playwright specs, which cannot inspect a
 * WebGL canvas through the DOM. Deliberately narrow: node positions, their
 * depth from the camera and their screen projection, so a spec can drive a
 * real drag instead of faking one and can check the plane it moved in.
 */
declare global {
  interface Window {
    __ariadneGraph?: {
      firstNode(): { id: string; screenX: number; screenY: number } | null
      nodePosition(id: string): { x: number; y: number; z: number } | null
      positions(): {
        id: string
        type: string
        x: number
        y: number
        z: number
        radius: number
      }[]
      cameraDepth(id: string): number | null
      depthSpread(): number
      coverage(): { fill: number; inside: number }
      labels(): {
        id: string
        visible: boolean
        x: number
        y: number
        widthPx: number
        heightPx: number
      }[]
    }
  }
}

/** A built label sprite, and what the declutter pass needs to place it. */
type LabelEntry = { sprite: Sprite; aspect: number; offsetY: number }

type Rect = { left: number; right: number; top: number; bottom: number }

/**
 * The pixel box a label's *ink* occupies on screen, given its anchor.
 *
 * Not the sprite's box: the texture carries transparent padding around the
 * glyphs (see `LABEL_INK_INSET`), and counting that as solid would hide labels
 * that never visually touch. `LABEL_GAP` is then added back as deliberate
 * clearance, so the two numbers stay separable -- one is a fact about the
 * texture, the other is a choice about how close is too close.
 *
 * The anchor is the label's bottom centre, which is where a screen-space
 * sprite with `center = (0.5, 0)` sits.
 */
function labelInkRect(x: number, y: number, height: number, aspect: number) {
  const inset = height * LABEL_INK_INSET
  const halfWidth = (height * aspect) / 2 - inset + LABEL_GAP
  return {
    left: x - halfWidth,
    right: x + halfWidth,
    top: y - height + inset - LABEL_GAP,
    bottom: y - inset + LABEL_GAP,
  }
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  )
}

function graphObjectOf(object: Object3D | null): ThreeGraphObject | null {
  let current: Object3D | null = object
  while (current) {
    if ("__graphObjType" in current) return current as ThreeGraphObject
    current = current.parent
  }
  return null
}

function nodeOf(object: Object3D | null): SceneNode | null {
  const found = graphObjectOf(object)
  if (found?.__graphObjType !== "node") return null
  return (found.__data as SceneNode) ?? null
}

/**
 * The nearest *node* along a ray, ignoring links and arrowheads in front of
 * it.
 *
 * Taking `hits[0]` was wrong and only looked right in 2D: a link tube leaves
 * a node at its centre, so the ray through a node very often meets an edge
 * before the sphere. Links are not selectable, so they must not block the
 * node behind them -- while a *node* in front still does, which is the
 * occlusion 3D actually needs to respect.
 */
function nearestNodeHit(hits: { object: Object3D }[]): SceneNode | null {
  for (const hit of hits) {
    const node = nodeOf(hit.object)
    if (node) return node
  }
  return null
}

function positionOf(node: SceneNode): Vector3 {
  return new Vector3(node.x ?? 0, node.y ?? 0, node.z ?? 0)
}

/**
 * Stable node objects across re-filters.
 *
 * The force layout writes `x`/`y`/`z`/`fx`/`fy`/`fz` onto the very objects it
 * is handed, so reusing them per id is what keeps a filter change from
 * teleporting the whole graph -- and what makes a pin survive one.
 */
function useSceneGraph(nodes: GraphNode[], edges: GraphEdge[]) {
  const cache = useRef(new Map<string, SceneNode>())
  return useMemo(() => {
    const next = new Map<string, SceneNode>()
    for (const node of nodes) {
      const existing = cache.current.get(node.id)
      next.set(node.id, existing ? Object.assign(existing, node) : { ...node })
    }
    cache.current = next
    const links: SceneLink[] = edges.map((edge) => ({
      key: edgeKey(edge),
      type: edge.type,
      source: edge.source,
      target: edge.target,
    }))
    return { nodes: [...next.values()], links }
  }, [nodes, edges])
}

type SceneProps = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  palette: GraphPalette
  mode: GraphMode
  layout: GraphLayout
  selectedId: string | null
  highlight: Neighborhood
  reducedMotion: boolean
  /** Pinned node ids. The single source of truth for layout constraints. */
  pinnedIds: string[]
  onSelect: (id: string | null) => void
  onSettledChange: (settled: boolean) => void
  onZoomChange: (zoom: number) => void
  onPinnedChange: (pinned: string[]) => void
  onHover: (node: GraphNode | null) => void
  /** How many cycles the flow layout had to break to layer the graph. */
  onDagLoops: (count: number) => void
}

function Scene(props: SceneProps) {
  const {
    nodes,
    edges,
    palette,
    mode,
    layout,
    selectedId,
    highlight,
    reducedMotion,
    pinnedIds,
    onSelect,
    onSettledChange,
    onZoomChange,
    onPinnedChange,
    onHover,
    onDagLoops,
  } = props

  const is3d = mode === "3d"
  const flow = layout === "flow"
  /** The renderer's node-size unit, which the collision radius is sized from. */
  const relSize = is3d ? NODE_REL_SIZE_3D : NODE_REL_SIZE_2D
  const graphRef = useRef<GraphMethods<SceneNode, SceneLink> | undefined>(
    undefined,
  )
  const data = useSceneGraph(nodes, edges)
  const [dragging, setDragging] = useState(false)
  const camera = useThree((state) => state.camera)
  const size = useThree((state) => state.size)
  const domElement = useThree((state) => state.gl.domElement)
  const invalidate = useThree((state) => state.invalidate)
  const raycaster = useThree((state) => state.raycaster)
  const scene = useThree((state) => state.scene)

  /** Camera state that is not on the camera: orbit target and zoom unit. */
  const rig = useRef(makeRig())

  /**
   * Live in-flight drag, and the current viewport, held in refs.
   *
   * Both are read by the pointer handlers below, and neither may be captured
   * in that effect's closure: a re-render that changes any of its
   * dependencies re-subscribes the listeners, and a drag begun before that
   * would silently lose its state mid-gesture. (It does happen -- hovering a
   * node re-renders this component.)
   */
  const sizeRef = useRef(size)
  sizeRef.current = size
  const dragRef = useRef({
    mode: "none" as "none" | "pan" | "orbit" | "node",
    node: null as SceneNode | null,
    origin: new Vector3(),
    pointerX: 0,
    pointerY: 0,
    lastX: 0,
    lastY: 0,
    camX: 0,
    camY: 0,
    pan: false,
    moved: 0,
    down: false,
  })
  const pinnedRef = useRef<Set<string>>(new Set())
  /** The node under the current press, from our own raycast on pointerdown. */
  const pendingNode = useRef<SceneNode | null>(null)
  /** Read by the pointer handlers; refs so a selection does not resubscribe. */
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const userMovedCamera = useRef(false)
  const shouldFit = useRef(true)

  /** The opening camera move, while it is running. */
  const intro = useRef<{
    start: number
    from: { direction: Vector3; distance: number }
  } | null>(null)
  const introDone = useRef(false)

  /**
   * How long after a commit to keep asking for frames.
   *
   * `three-forcegraph` rebuilds its meshes asynchronously when an accessor
   * changes, which lands *after* the commit that changed it. With
   * `frameloop="demand"` a single invalidate therefore paints the old
   * materials and stops -- selection highlighting would update the state and
   * not the picture. A short window of frames covers the rebuild without
   * going back to running the loop forever.
   */
  const dirtyUntil = useRef(0)

  /**
   * Fog is the main depth cue in 3D, so its range tracks the camera rather
   * than being fixed: zooming in must not push the whole graph into haze.
   */
  const updateFog = useCallback(() => {
    const fog = scene.fog as Fog | null
    if (!fog || !("near" in fog)) return
    const distance = camera.position.distanceTo(rig.current.target)
    fog.near = distance * 0.4
    fog.far = distance * 2.4
  }, [scene, camera])

  useFrame(() => {
    graphRef.current?.tickFrame()

    const running = intro.current
    if (running) {
      const t = Math.min(1, (performance.now() - running.start) / INTRO_MS)
      const eased = 1 - (1 - t) ** 3
      const direction = running.from.direction
        .clone()
        .lerp(fitDirection(flow), eased)
        .normalize()
      const distance =
        running.from.distance +
        (rig.current.fitDistance - running.from.distance) * eased
      camera.position
        .copy(rig.current.target)
        .add(direction.multiplyScalar(distance))
      camera.lookAt(rig.current.target)
      camera.updateMatrixWorld()
      if (t >= 1) {
        intro.current = null
        onSettledChange(true)
      }
      invalidate()
    }

    if (is3d) updateFog()
    if (performance.now() < dirtyUntil.current) invalidate()
  })

  // A new node set is a new picture: fit it once, unless the user has taken
  // the camera somewhere themselves. Compared during render rather than in an
  // effect because the flag has to be set before the layout can settle.
  const lastData = useRef(data)
  if (lastData.current !== data) {
    lastData.current = data
    shouldFit.current = true
  }

  // A layout switch is a new picture too, and this is not optional: force and
  // flow put the same nodes in wholly different places, so keeping the old
  // camera means framing one arrangement for the other. It clipped -- switching
  // to flow left the outermost nodes and their labels off the canvas edge,
  // because a mode change remounts the canvas and refits while a *layout*
  // change does neither.
  const lastLayout = useRef(layout)
  if (lastLayout.current !== layout) {
    lastLayout.current = layout
    shouldFit.current = true
  }

  /**
   * The x each layered node was assigned by the flow layout.
   *
   * `dagMode` implements a layer by *fixing* `node.fx`, which is the same
   * channel a pin uses -- so unpinning a node in flow mode has to put it back
   * on its column rather than cutting it loose, and that column number has to
   * come from somewhere. It is read back in `handleFinishUpdate`, which is the
   * hook that fires immediately after the layering is applied.
   */
  const layerX = useRef(new Map<string, number>())

  /**
   * Reheat the simulation, but not before it exists.
   *
   * `d3ReheatSimulation` sets `engineRunning`, and the very next frame ticks
   * whatever layout the library has built -- which, between mount and the
   * library's first (debounced) update, is nothing at all. Reheating in that
   * window throws inside the render loop. Every reheat goes through here so
   * the window is closed once rather than at each call site.
   */
  const engineReady = useRef(false)
  const reheat = useCallback(() => {
    if (!engineReady.current) return
    graphRef.current?.d3ReheatSimulation()
  }, [])

  /**
   * Pins are layout *constraints*, so they are applied to the simulation's
   * own `fx`/`fy`/`fz` and the layout is reheated -- the rest of the graph
   * then settles around them. Overriding drawn positions instead would leave
   * the simulation working from coordinates the user can see are wrong. The
   * third axis is the only thing 3D adds here.
   *
   * Returns whether anything moved, because two callers need to know: the
   * effect below, and `handleFinishUpdate` -- `three-forcegraph` unfixes
   * *every* node when `dagMode` is switched off, so leaving flow mode would
   * otherwise silently drop the user's pins.
   */
  const applyPins = useCallback(() => {
    const wanted = pinnedRef.current
    let changed = false
    for (const node of data.nodes) {
      if (wanted.has(node.id)) {
        if (node.fx === undefined) {
          node.fx = node.x ?? 0
          node.fy = node.y ?? 0
          node.fz = node.z ?? 0
          changed = true
        }
        continue
      }
      // Not pinned. In flow mode the layer axis belongs to the layout, so an
      // unpinned layered node keeps its column and only frees the others.
      const layer =
        flow && isFlowNode(node) ? layerX.current.get(node.id) : undefined
      if (node.fx === layer && node.fy === undefined && node.fz === undefined) {
        continue
      }
      node.fx = layer
      node.fy = undefined
      node.fz = undefined
      changed = true
    }
    return changed
  }, [data, flow])

  useEffect(() => {
    pinnedRef.current = new Set(pinnedIds)
    if (!applyPins()) return
    onSettledChange(false)
    reheat()
  }, [pinnedIds, applyPins, onSettledChange, reheat])

  const showLabels = data.nodes.length <= LABEL_LIMIT

  /** Edge count per node. Only 3D uses it -- see `nodeVal`. */
  const degrees = useMemo(() => {
    const counts = new Map<string, number>()
    for (const edge of edges) {
      counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1)
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
    }
    return counts
  }, [edges])

  const nodeColor = useCallback(
    (node: SceneNode) => {
      if (node.id === selectedId) return palette.highlight
      if (selectedId && !highlight.nodeIds.has(node.id)) return palette.dim
      return palette.node[node.type] ?? palette.fallback
    },
    [palette, selectedId, highlight],
  )

  // Scale by degree in 3D only: it is a depth/structure cue that keeps
  // hubs legible while the camera turns, and the 2D reading view is
  // better off uniform (task 0050 prefers readability in the default).
  const degreeScale = useCallback(
    (node: SceneNode) =>
      is3d ? 1 + Math.log1p(degrees.get(node.id) ?? 0) * 0.6 : 1,
    [is3d, degrees],
  )

  const nodeVal = useCallback(
    (node: SceneNode) => {
      let value = 1
      if (node.id === selectedId) value = 9
      // The container every step hangs off, so it reads as the anchor.
      else if (node.type === "Process") value = 6
      else if (selectedId && highlight.nodeIds.has(node.id)) value = 2.5
      return value * degreeScale(node)
    },
    [selectedId, highlight, degreeScale],
  )

  /**
   * The node's size *as a fact about the graph*: type and degree, with the
   * selection deliberately left out.
   *
   * This, not `nodeVal`, is what the collision radius is sized from. A
   * selected node draws larger, and if the layout followed that, clicking a
   * node would shove its neighbours aside -- a graph that rearranges itself
   * when you point at something is far worse than a moment of overlap around
   * the one node you are already looking at. The difference is a few world
   * units and `COLLIDE_PADDING` absorbs most of it.
   */
  const layoutVal = useCallback(
    (node: SceneNode) => (node.type === "Process" ? 6 : 1) * degreeScale(node),
    [degreeScale],
  )
  const layoutValRef = useRef(layoutVal)
  layoutValRef.current = layoutVal

  const linkDistance = is3d ? LINK_DISTANCE_3D : LINK_DISTANCE_2D

  const anchors = useMemo(
    () => processAnchors(nodes, edges, { is3d, linkDistance }),
    [nodes, edges, is3d, linkDistance],
  )

  /**
   * Configure the simulation (task 0054).
   *
   * Before this, nothing here was set at all: the picture was d3-force's stock
   * defaults, which is why nodes overlapped and everything bunched. Every
   * number is justified in `forces.ts`, next to the constant rather than here.
   *
   * The forces are installed through `d3Force`, the escape hatch
   * `three-forcegraph` provides for exactly this, so the library still owns
   * the simulation and we own only its configuration -- the same line task
   * 0043 drew for the meshes.
   */
  useEffect(() => {
    const graph = graphRef.current
    if (!graph) return
    const setForce = graph.d3Force as unknown as (
      name: string,
      force: unknown,
    ) => void

    graph.d3Force("link")?.distance(linkDistance)
    graph
      .d3Force("charge")
      ?.strength(
        flow
          ? is3d
            ? CHARGE_STRENGTH_FLOW_3D
            : CHARGE_STRENGTH_FLOW_2D
          : is3d
            ? CHARGE_STRENGTH_3D
            : CHARGE_STRENGTH_2D,
      )
      .distanceMax(is3d ? CHARGE_DISTANCE_MAX_3D : CHARGE_DISTANCE_MAX_2D)

    setForce(
      "collide",
      collideForce(
        (node) =>
          nodeRadius(layoutValRef.current(node as SceneNode), relSize) +
          COLLIDE_PADDING,
      ),
    )
    setForce(
      "cluster",
      anchors.size === 0
        ? null
        : clusterForce(anchors, (node) => (node as SceneNode).id, {
            // In flow mode the layer axis is the DAG's; pulling on it too
            // would put the islands and the layers in a tug of war.
            frozenAxis: flow ? "x" : undefined,
          }),
    )
    reheat()
  }, [is3d, flow, linkDistance, anchors, relSize, reheat])

  /**
   * Cycles the flow layout had to break.
   *
   * `dagMode` needs an acyclic graph and real process graphs are not acyclic --
   * a rework loop ("send it back to inspection") is a cycle, and it is a
   * finding, not a defect. Left unhandled, `three-forcegraph` *throws* on the
   * first one and the view goes blank, so the decision here is deliberate:
   * report the loop and lay the graph out anyway, with the back-edge simply
   * not constraining the layering. The count is surfaced in the toolbar rather
   * than swallowed, because a graph that could not be fully layered should say
   * so instead of quietly showing an approximation.
   */
  const dagLoops = useRef(0)
  const handleDagError = useCallback(() => {
    dagLoops.current += 1
  }, [])

  /**
   * When the layering will re-run, and therefore when the count is stale.
   *
   * Tracked during render rather than in an effect, for the same reason
   * `shouldFit` above is: the flag has to be set before the library's
   * (debounced) update runs, and `handleFinishUpdate` -- which fires at the end
   * of that update, with every loop already reported -- is where it is read.
   *
   * The first attempt used an invalidation-only effect (`[flow, data]` in the
   * dependency list, neither referenced in the body) and a microtask. It was
   * wrong twice over: the ordering against the microtask was not guaranteed,
   * and Biome's `useExhaustiveDependencies` fix quietly deleted both
   * dependencies as unused, leaving a count that never reset. A ref compared
   * during render cannot be stripped by a linter and has no ordering to lose.
   */
  const lastDagInput = useRef({ data, flow })
  const dagStale = useRef(true)
  if (
    lastDagInput.current.data !== data ||
    lastDagInput.current.flow !== flow
  ) {
    lastDagInput.current = { data, flow }
    dagLoops.current = 0
    dagStale.current = true
  }

  /**
   * The built label sprites, by node id, so the declutter pass can reach them
   * without walking the scene graph every frame.
   */
  const labelSprites = useRef(new Map<string, LabelEntry>())

  useEffect(() => {
    const sprites = labelSprites.current
    if (!showLabels) {
      sprites.clear()
      return
    }
    const live = new Set(data.nodes.map((node) => node.id))
    for (const id of [...sprites.keys()]) {
      if (!live.has(id)) sprites.delete(id)
    }
  }, [data, showLabels])

  const nodeThreeObject = useCallback(
    (node: SceneNode) => {
      if (!showLabels) return null as unknown as Object3D
      const dimmed = Boolean(selectedId) && !highlight.nodeIds.has(node.id)
      const text = shortLabel(node.label || node.id)
      // Sprites are billboards, so labels face the camera in 3D for free --
      // which is the property 3D needs and 2D never exercised.
      //
      // 3D additionally draws them in screen space, at one fixed pixel height
      // (see `LABEL_PX`). 2D is left exactly as it was: under an orthographic
      // camera a world-space sprite is already uniform, and its growing with
      // the zoom is the right behaviour for a diagram you read flat.
      //
      // The viewport is read from a *ref*, and deliberately is not a
      // dependency of this callback. Making it one rebuilds every node object
      // whenever the canvas resizes, which is both wasteful and enough churn
      // to break the settling handshake on a mode switch -- the pixel height
      // is re-applied per frame in `declutterLabels` instead.
      const sprite = makeLabelSprite(
        text,
        dimmed ? palette.dim : palette.foreground,
        is3d
          ? screenLabelScale(camera, sizeRef.current, LABEL_PX)
          : LABEL_WORLD_HEIGHT,
        // The halo is the 3D backdrop token, so a label reads as if it were
        // sitting on the empty scene however much geometry it happens to
        // cross. Both are theme tokens; neither is a literal.
        { screenSpace: is3d, halo: is3d ? palette.space : undefined },
      )
      const offsetY = nodeRadius(nodeVal(node), relSize) + 3.5
      sprite.position.set(0, offsetY, 0)
      // Registered in both modes: 2D never runs the declutter pass, but the
      // introspection below has to be able to report that it did not.
      labelSprites.current.set(node.id, {
        sprite,
        aspect: labelAspect(text),
        offsetY,
      })
      return sprite
    },
    [
      showLabels,
      palette,
      selectedId,
      highlight,
      nodeVal,
      is3d,
      camera,
      relSize,
    ],
  )

  /**
   * **Decision (task 0053): which label survives a collision.**
   *
   * Not the nearest to the camera -- that was the old, accidental rule and the
   * whole complaint. The order here is the order the *reading task* cares
   * about ("check a fact against its evidence", task 0044): whatever is
   * selected, then its neighbours, then the `Process` that contains
   * everything, then hubs by degree. Depth is not in it.
   *
   * A real collision pass was chosen over the cheaper options (a zoom
   * threshold, or labelling only the selection and its neighbours) because
   * those all fail the binding constraint: with nothing selected, a 25-node
   * graph would show no text at all, which is a worse view than the one being
   * fixed. A collision pass instead hides the *minimum* that has to go, and
   * hidden labels come back as soon as zooming or orbiting parts them.
   */
  const labelRank = useCallback(
    (node: SceneNode) => {
      if (node.id === selectedId) return 1e9
      if (selectedId && highlight.nodeIds.has(node.id)) return 1e8
      const degree = degrees.get(node.id) ?? 0
      return (node.type === "Process" ? 1e4 : 0) + degree
    },
    [selectedId, highlight, degrees],
  )

  /**
   * Hide the labels that would be drawn on top of one another.
   *
   * Run from `useFrame`, so it costs nothing once the view has settled and
   * stopped rendering; it never calls `invalidate` itself, so it cannot keep
   * the loop alive. Above `LABEL_LIMIT` there are no labels at all and this
   * returns immediately -- which is why the 1200-node settling spec is
   * unaffected. Below it the pass is a sort plus a greedy scan over at most
   * 250 rectangles.
   */
  const declutterLabels = useCallback(() => {
    if (!is3d || !showLabels) return
    const { width, height } = sizeRef.current
    // The pixel height, re-derived from the live viewport: this is also where
    // a resize reaches the labels (see `nodeThreeObject`).
    const scaleY = screenLabelScale(camera, sizeRef.current, LABEL_PX)
    const projected = new Vector3()
    const candidates: { sprite: Sprite; rank: number; rect: Rect }[] = []

    for (const node of data.nodes) {
      const entry = labelSprites.current.get(node.id)
      if (!entry) continue
      entry.sprite.scale.set(scaleY * entry.aspect, scaleY, 1)
      if (node.x === undefined) {
        entry.sprite.visible = false
        continue
      }
      projected
        .set(node.x, (node.y ?? 0) + entry.offsetY, node.z ?? 0)
        .project(camera)
      if (projected.z > 1) {
        entry.sprite.visible = false
        continue
      }
      const x = (projected.x * 0.5 + 0.5) * width
      const y = (-projected.y * 0.5 + 0.5) * height
      const rect = labelInkRect(x, y, LABEL_PX, entry.aspect)
      if (
        rect.right < 0 ||
        rect.left > width ||
        rect.bottom < 0 ||
        rect.top > height
      ) {
        entry.sprite.visible = false
        continue
      }
      candidates.push({ sprite: entry.sprite, rank: labelRank(node), rect })
    }

    candidates.sort((a, b) => b.rank - a.rank)
    const kept: Rect[] = []
    for (const candidate of candidates) {
      const clash = kept.some((rect) => rectsOverlap(rect, candidate.rect))
      candidate.sprite.visible = !clash
      if (!clash) kept.push(candidate.rect)
    }
  }, [is3d, showLabels, data, camera, labelRank])

  // Registered after the camera frame above, so it sees the pose this frame
  // will actually be drawn with -- including the last frame of the intro move.
  useFrame(declutterLabels)

  const linkColor = useCallback(
    (link: SceneLink) => {
      if (!selectedId) return palette.edge
      return highlight.edgeKeys.has(link.key) ? palette.highlight : palette.dim
    },
    [palette, selectedId, highlight],
  )

  /**
   * Link width is in *world* units, so it had to grow with the spacing.
   *
   * This is the one place the tuning made something worse before it was
   * caught. A 0.5-unit link drew about 3.5 pixels wide against the old packed
   * layout; against the tuned one the camera sits five times further back and
   * the same link is sub-pixel -- long, faint and impossible to follow, which
   * is the opposite of what spreading the graph out was for. The widths below
   * are the old ones scaled by the same factor the node size was (`relSize`
   * over the stock 4), so an edge keeps its weight relative to what it
   * connects.
   *
   * Deliberately width and not colour: the edge colour is a theme token and
   * darkening it to compensate would be styling around a geometry bug.
   */
  const linkWidth = useCallback(
    (link: SceneLink) => {
      const highlighted =
        Boolean(selectedId) && highlight.edgeKeys.has(link.key)
      const scale = relSize / 4
      if (!is3d) return (highlighted ? 1.4 : 0.5) * scale
      // Thicker in 3D: a tube catches the lighting and reads as a solid
      // strand, where a hairline disappears the moment it turns edge-on.
      return (highlighted ? 2.2 : 0.9) * scale
    },
    [selectedId, highlight, is3d, relSize],
  )

  const fitToGraph = useCallback(() => {
    const bbox = graphRef.current?.getGraphBbox()
    if (!bbox) return
    // The drawn box and the node positions inside it: the fit needs both, and
    // what separates them is the room the node spheres take (see `fitCamera`).
    // A 3D label no longer shows up in the drawn box at all, so each point
    // also carries the fraction of the frame its own label will cover.
    const points: FitPoint[] = data.nodes
      .filter((node) => node.x !== undefined)
      .map((node) => {
        const position = positionOf(node)
        if (!is3d || !showLabels) return { position }
        const aspect = labelAspect(shortLabel(node.label || node.id))
        return {
          position,
          marginX: (LABEL_PX * aspect) / Math.max(size.width, 1),
          marginY: (LABEL_PX * 2) / Math.max(size.height, 1),
        }
      })
    fitCamera(
      mode,
      camera,
      rig.current,
      size,
      bbox as Bbox,
      points,
      fitDirection(flow),
    )
    onZoomChange(rig.current.zoom)
    updateFog()
    invalidate()
  }, [
    mode,
    is3d,
    showLabels,
    camera,
    size,
    data,
    invalidate,
    onZoomChange,
    updateFog,
    flow,
  ])

  /**
   * Reframe when the canvas changes size (task 0052).
   *
   * Collapsing a side panel or maximising the view hands the renderer a
   * different rectangle, and a fit computed for the old one is simply wrong in
   * the new one -- cropped when it grows narrower, marooned in the middle when
   * it grows wider. `useThree().size` is r3f's own resize observation, so this
   * covers every cause: panels, the app sidebar, the window.
   *
   * A camera the *user* has moved is left alone. Their framing is a deliberate
   * choice, and yanking it back to the whole graph because a panel closed
   * would be a worse failure than the stale framing this fixes.
   */
  const lastFitSize = useRef({ width: 0, height: 0 })
  useEffect(() => {
    const previous = lastFitSize.current
    if (previous.width === size.width && previous.height === size.height) return
    lastFitSize.current = { width: size.width, height: size.height }
    if (previous.width === 0 || userMovedCamera.current) return
    fitToGraph()
  }, [size, fitToGraph])

  /** The meshes have finished rebuilding: paint them. */
  const handleFinishUpdate = useCallback(() => {
    // This fires at the end of the library's update, which is where the flow
    // layout has just written its layer coordinates -- so it is the one moment
    // they can be read back, and the one moment the pins it may have cleared
    // can be put back.
    if (flow) {
      for (const node of data.nodes) {
        if (!isFlowNode(node) || node.fx === undefined) continue
        if (pinnedRef.current.has(node.id)) continue
        layerX.current.set(node.id, node.fx)
      }
    } else {
      layerX.current.clear()
    }
    engineReady.current = true
    if (dagStale.current) {
      dagStale.current = false
      onDagLoops(flow ? dagLoops.current : 0)
    }
    if (applyPins()) reheat()
    dirtyUntil.current = performance.now() + 200
    invalidate()
  }, [invalidate, flow, data, applyPins, reheat, onDagLoops])

  const handleEngineStop = useCallback(() => {
    if (shouldFit.current && !userMovedCamera.current) {
      shouldFit.current = false
      fitToGraph()
      if (is3d && !reducedMotion && !introDone.current) {
        // Arrive with a move rather than a fully formed blob. It is bounded:
        // `settled` is reported when it ends, so rendering still stops.
        introDone.current = true
        intro.current = {
          start: performance.now(),
          from: introPose(rig.current, fitDirection(flow)),
        }
        invalidate()
        return
      }
    }
    onSettledChange(true)
    invalidate()
  }, [fitToGraph, onSettledChange, invalidate, is3d, reducedMotion, flow])

  // Selection, palette and filters all change what the meshes look like.
  // Deliberately dependency-free: any render can be the one that did.
  useEffect(() => {
    dirtyUntil.current = performance.now() + 600
    invalidate()
  })

  // ---- camera + drag interaction (ours, not the library's) ---------------
  useEffect(() => {
    const drag = dragRef.current

    /** Any deliberate camera input ends the opening move immediately. */
    const cancelIntro = () => {
      if (!intro.current) return
      intro.current = null
      onSettledChange(true)
    }

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      cancelIntro()
      zoomBy(mode, camera, rig.current, Math.exp(-event.deltaY * 0.0015))
      userMovedCamera.current = true
      onZoomChange(rig.current.zoom)
      invalidate()
    }

    const pointer = new Vector2()
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      // Which node (if any) is under the press. Raycasting it ourselves keeps
      // hit-testing on our side of the line rather than the library's.
      const rect = domElement.getBoundingClientRect()
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      )
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(scene.children, true)
      pendingNode.current = nearestNodeHit(hits)

      drag.down = true
      drag.moved = 0
      drag.pan = event.shiftKey
      drag.pointerX = event.clientX
      drag.pointerY = event.clientY
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      drag.camX = camera.position.x
      drag.camY = camera.position.y
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!drag.down) return
      const dx = event.clientX - drag.pointerX
      const dy = event.clientY - drag.pointerY
      const stepX = event.clientX - drag.lastX
      const stepY = event.clientY - drag.lastY
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy))
      if (drag.moved < DRAG_SLOP) return

      if (drag.mode === "none") {
        const node = pendingNode.current
        if (node) {
          drag.mode = "node"
          drag.node = node
          // The drag plane is fixed here, at the node's position when the
          // press began -- see `dragDelta`'s stated rule.
          drag.origin = positionOf(node)
          node.fx = drag.origin.x
          node.fy = drag.origin.y
          node.fz = drag.origin.z
          onPinnedChange([...new Set([...pinnedRef.current, node.id])])
          onSettledChange(false)
          setDragging(true)
          reheat()
        } else {
          // Empty space: 2D can only pan; 3D orbits, and pans on shift.
          drag.mode = mode === "2d" || drag.pan ? "pan" : "orbit"
          cancelIntro()
        }
      }

      if (drag.mode === "node" && drag.node) {
        const delta = dragDelta(
          mode,
          camera,
          sizeRef.current,
          drag.origin,
          dx,
          dy,
        )
        drag.node.fx = drag.origin.x + delta.x
        drag.node.fy = drag.origin.y + delta.y
        drag.node.fz = drag.origin.z + delta.z
      } else if (drag.mode === "pan") {
        if (mode === "2d") {
          camera.position.x = drag.camX - dx / rig.current.zoom
          camera.position.y = drag.camY + dy / rig.current.zoom
        } else {
          panCamera(mode, camera, rig.current, sizeRef.current, stepX, stepY)
        }
        userMovedCamera.current = true
      } else if (drag.mode === "orbit") {
        orbitCamera(camera, rig.current, stepX, stepY)
        userMovedCamera.current = true
      }
      invalidate()
    }

    const onPointerUp = () => {
      if (drag.mode === "node") setDragging(false)
      // A press that never travelled is a click, and it selects the node our
      // own raycast found. Selection is ours rather than the library's
      // `onNodeClick` for the same reason hit-testing is: its hit is whatever
      // mesh is frontmost, so a link crossing in front of a node swallows the
      // click -- which is common in 3D and happens in 2D too.
      const clicked = drag.down && drag.moved < DRAG_SLOP
      const node = pendingNode.current
      drag.mode = "none"
      drag.node = null
      drag.down = false
      pendingNode.current = null
      if (clicked && node) {
        onSelectRef.current(node.id === selectedIdRef.current ? null : node.id)
      }
      invalidate()
    }

    domElement.addEventListener("wheel", onWheel, { passive: false })
    domElement.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
    return () => {
      domElement.removeEventListener("wheel", onWheel)
      domElement.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
    }
  }, [
    mode,
    camera,
    domElement,
    invalidate,
    raycaster,
    scene,
    onZoomChange,
    onPinnedChange,
    onSettledChange,
    reheat,
  ])

  useEffect(() => {
    const ndc = new Vector2()
    window.__ariadneGraph = {
      /**
       * A node that is genuinely clickable: projected inside the viewport,
       * and the frontmost node not just under its own centre but over a small
       * neighbourhood of it. Occlusion is real in 3D -- a small node sitting
       * just in front will win a single-pixel test and lose one a pixel
       * over -- so a spec that clicked a centre-only match would be flaky for
       * a reason that has nothing to do with what it is testing.
       */
      firstNode: () => {
        const margin = 4
        for (const node of data.nodes) {
          if (node.x === undefined) continue
          const projected = positionOf(node).project(camera)
          if (Math.abs(projected.x) > 0.9 || Math.abs(projected.y) > 0.9) {
            continue
          }
          const offsets: [number, number][] = [
            [0, 0],
            [margin, 0],
            [-margin, 0],
            [0, margin],
            [0, -margin],
          ]
          const frontmost = offsets.every(([ox, oy]) => {
            ndc.set(
              projected.x + (ox * 2) / size.width,
              projected.y + (oy * 2) / size.height,
            )
            raycaster.setFromCamera(ndc, camera)
            const hits = raycaster.intersectObjects(scene.children, true)
            return nearestNodeHit(hits)?.id === node.id
          })
          if (!frontmost) continue
          return {
            id: node.id,
            screenX: (projected.x * 0.5 + 0.5) * size.width,
            screenY: (-projected.y * 0.5 + 0.5) * size.height,
          }
        }
        return null
      },
      nodePosition: (id: string) => {
        const node = data.nodes.find((candidate) => candidate.id === id)
        if (!node) return null
        const { x, y, z } = positionOf(node)
        return { x, y, z }
      },
      /**
       * Every settled position, with the radius the renderer draws there
       * (task 0054).
       *
       * The radius is the point: "no two nodes overlap" is only a testable
       * claim if a spec can ask how big each node actually is, and
       * `cbrt(nodeVal) * nodeRelSize` is a fact about the library's geometry
       * that a spec should not be re-deriving. Positions, not projections, so
       * the answer is the same in 2D and 3D and independent of the camera.
       */
      positions: () =>
        data.nodes
          .filter((node) => node.x !== undefined)
          .map((node) => ({
            id: node.id,
            type: node.type,
            x: node.x ?? 0,
            y: node.y ?? 0,
            z: node.z ?? 0,
            radius: nodeRadius(nodeVal(node), relSize),
          })),
      cameraDepth: (id: string) => {
        const node = data.nodes.find((candidate) => candidate.id === id)
        return node ? depthOf(camera, positionOf(node)) : null
      },
      depthSpread: () => {
        const zs = data.nodes.map((node) => node.z ?? 0)
        if (zs.length === 0) return 0
        return Math.max(...zs) - Math.min(...zs)
      },
      /**
       * How much of the frame the drawn graph occupies, and whether any of it
       * has fallen outside (task 0052).
       *
       * Both numbers are read off the projection, so they mean the same thing
       * under an orthographic and a perspective camera -- which is exactly
       * what "3D should fill the canvas comparably to 2D" needs in order to
       * be a testable claim rather than an opinion about a screenshot.
       */
      coverage: () => {
        let minX = Number.POSITIVE_INFINITY
        let maxX = Number.NEGATIVE_INFINITY
        let minY = Number.POSITIVE_INFINITY
        let maxY = Number.NEGATIVE_INFINITY
        let inside = 0
        let total = 0
        for (const node of data.nodes) {
          if (node.x === undefined) continue
          const projected = positionOf(node).project(camera)
          total += 1
          if (Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1) {
            inside += 1
          }
          minX = Math.min(minX, projected.x)
          maxX = Math.max(maxX, projected.x)
          minY = Math.min(minY, projected.y)
          maxY = Math.max(maxY, projected.y)
        }
        if (total === 0) return { fill: 0, inside: 0 }
        return {
          fill: Math.max(maxX - minX, maxY - minY) / 2,
          inside: inside / total,
        }
      },
      /**
       * The label sprites as drawn (task 0053): whether each survived the
       * declutter pass, where its anchor projects to, and its size in pixels.
       *
       * Size in *pixels* is the point. "Label size no longer encodes camera
       * distance" is only a testable claim once the drawn size is readable
       * from outside, and a WebGL canvas offers no other way to read it.
       *
       * `x`/`y` are the centre of the drawn ink and `widthPx`/`heightPx` its
       * extent -- the same box `labelInkRect` gives the declutter pass, minus
       * its clearance, so "these two labels overlap" means the same thing to a
       * spec as it does to the renderer.
       */
      labels: () => {
        const projected = new Vector3()
        const out = []
        for (const node of data.nodes) {
          const entry = labelSprites.current.get(node.id)
          if (!entry || node.x === undefined) continue
          projected
            .set(node.x, (node.y ?? 0) + entry.offsetY, node.z ?? 0)
            .project(camera)
          const drawn = labelHeightPx(mode, camera, size, entry.sprite.scale.y)
          const rect = labelInkRect(
            (projected.x * 0.5 + 0.5) * size.width,
            (-projected.y * 0.5 + 0.5) * size.height,
            drawn,
            entry.aspect,
          )
          out.push({
            id: node.id,
            visible: entry.sprite.visible,
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
            widthPx: rect.right - rect.left - 2 * LABEL_GAP,
            heightPx: rect.bottom - rect.top - 2 * LABEL_GAP,
          })
        }
        return out
      },
    }
    return () => {
      window.__ariadneGraph = undefined
    }
  }, [data, camera, size, raycaster, scene, mode, nodeVal, relSize])

  // The camera is created by the Canvas, so the rig's zoom has to be pushed
  // onto it once on mount -- otherwise the first wheel event zooms from a
  // number the camera never had.
  useEffect(() => {
    rig.current.zoom = is3d ? 1 : 3
    applyZoom(mode, camera, rig.current)
    onZoomChange(rig.current.zoom)
  }, [mode, is3d, camera, onZoomChange])

  return (
    <>
      {is3d ? (
        <>
          {/* Real lights, because the 2D view's flat shading is a choice for
              diagrams and does not carry over: in 3D, shading *is* the depth
              information. Every colour is a theme token (index.css). */}
          <ambientLight color={palette.fillLight} intensity={0.9} />
          <hemisphereLight
            args={[palette.keyLight, palette.fillLight, 1.1]}
            position={[0, 1, 0]}
          />
          <directionalLight
            color={palette.keyLight}
            intensity={2.4}
            position={[1, 1.5, 1]}
          />
          {/* Rim from behind, so silhouettes separate from the backdrop. */}
          <directionalLight
            color={palette.rimLight}
            intensity={1.6}
            position={[-1.3, -0.5, -1]}
          />
        </>
      ) : (
        /* Flat, even lighting: this is a 2D reading view, not a 3D scene, so
           shading would only add ambiguity to the node colours. */
        <ambientLight intensity={3} />
      )}
      <R3fForceGraph<SceneNode, SceneLink>
        ref={graphRef}
        graphData={data}
        numDimensions={is3d ? 3 : 2}
        nodeId="id"
        nodeRelSize={relSize}
        // Flow mode (task 0054). `dagNodeFilter` is the stated rule for which
        // types get a layer at all (see `forces.ts`); `onDagError` is what
        // keeps a cyclic graph -- which every real one is -- from throwing.
        dagMode={flow ? FLOW_DAG_MODE : undefined}
        dagNodeFilter={dagNodeFilter}
        dagLevelDistance={is3d ? DAG_LEVEL_DISTANCE_3D : DAG_LEVEL_DISTANCE_2D}
        onDagError={handleDagError}
        nodeColor={nodeColor}
        nodeVal={nodeVal}
        nodeOpacity={1}
        nodeResolution={is3d ? 20 : 12}
        nodeThreeObject={nodeThreeObject}
        nodeThreeObjectExtend={true}
        linkColor={linkColor}
        linkWidth={linkWidth}
        linkOpacity={0.9}
        linkResolution={is3d ? 8 : 6}
        // A slight curve in 3D separates edges that would otherwise overlap
        // exactly when the camera turns side-on. No moving link particles:
        // they look alive and never stop, which is the one thing this view
        // may not do.
        linkCurvature={is3d ? 0.12 : 0}
        // Also world units, and scaled with everything else for the same
        // reason the link width is.
        linkDirectionalArrowLength={(is3d ? 4 : 3) * (relSize / 4)}
        linkDirectionalArrowRelPos={1}
        linkDirectionalArrowColor={linkColor}
        warmupTicks={reducedMotion ? 400 : 0}
        cooldownTicks={reducedMotion ? 0 : Number.POSITIVE_INFINITY}
        cooldownTime={reducedMotion ? 0 : 6000}
        d3AlphaTarget={dragging ? 0.3 : 0}
        onEngineStop={handleEngineStop}
        onFinishUpdate={handleFinishUpdate}
        onNodeHover={(node) => onHover(node ?? null)}
      />
    </>
  )
}

export type GraphSceneProps = Omit<SceneProps, "onSettledChange"> & {
  settled: boolean
  onSettledChange: (settled: boolean) => void
}

export function GraphScene({ settled, ...props }: GraphSceneProps) {
  const is3d = props.mode === "3d"
  return (
    <Canvas
      // Remounting on a mode change is deliberate: the camera type itself
      // changes, and the simulation has to re-run anyway once it gains or
      // loses a dimension. Selection, pins and filters all live above this
      // component, so nothing the user chose is lost by it.
      key={props.mode}
      // Stop rendering once the layout settles: a simulation that never
      // stops burns GPU for no new information.
      frameloop={settled ? "demand" : "always"}
      orthographic={!is3d}
      camera={
        is3d
          ? { fov: FOV, position: [0, 0, 600], near: 1, far: 20000 }
          : { position: [0, 0, 1000], zoom: 3, near: 0.1, far: 4000 }
      }
      gl={{ antialias: true }}
      style={{ touchAction: "none" }}
    >
      <color
        attach="background"
        args={[is3d ? props.palette.space : props.palette.background]}
      />
      {/* Depth fade. Its range follows the camera (see `updateFog`); the
          initial numbers only cover the first frame. */}
      {is3d && <fog attach="fog" args={[props.palette.fog, 100, 2000]} />}
      <Scene {...props} />
    </Canvas>
  )
}
