import { Canvas, useFrame, useThree } from "@react-three/fiber"
import R3fForceGraph, { type GraphMethods } from "r3f-forcegraph"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { type Fog, type Object3D, Vector2, Vector3 } from "three"

import type { GraphEdge, GraphNode } from "@/client"
import {
  applyZoom,
  type Bbox,
  depthOf,
  dragDelta,
  FOV,
  fitCamera,
  fitDirection,
  type GraphMode,
  introPose,
  makeRig,
  orbitCamera,
  panCamera,
  zoomBy,
} from "./camera"
import type { GraphPalette } from "./colors"
import { edgeCurvatures, layoutForces, NODE_REL_SIZE_3D } from "./forces"
import { makeLabelSprite, shortLabel } from "./labels"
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
      cameraDepth(id: string): number | null
      depthSpread(): number
      coverage(): { fill: number; inside: number }
      layout(): {
        edgeLengths: number[]
        edgeLengthCv: number
        minSurfaceGap: number
      }
    }
  }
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
  selectedId: string | null
  highlight: Neighborhood
  reducedMotion: boolean
  /** Pinned node ids. The single source of truth for layout constraints. */
  pinnedIds: string[]
  /**
   * Ids of the nodes forming the sphere's spine (task 0059).
   *
   * Computed by `GraphView` via `spineGraph`, not derived here: the scene is
   * told what to draw and where the hierarchy lies, it does not decide.
   */
  spineIds: Set<string>
  /** Which spine node each satellite blooms from. See `spineGraph`. */
  anchors: Map<string, string>
  /**
   * Automation-readiness class per `DataElement` currently drilled into
   * (docs/process-model.md §6). Colouring by it is what makes a decision's
   * dependencies readable as *why* it cannot be automated rather than as a
   * pile of data.
   */
  elementClasses: Map<string, string>
  onSelect: (id: string | null) => void
  onSettledChange: (settled: boolean) => void
  onZoomChange: (zoom: number) => void
  onPinnedChange: (pinned: string[]) => void
  onHover: (node: GraphNode | null) => void
}

function Scene(props: SceneProps) {
  const {
    nodes,
    edges,
    palette,
    mode,
    selectedId,
    highlight,
    reducedMotion,
    pinnedIds,
    spineIds,
    anchors,
    elementClasses,
    onSelect,
    onSettledChange,
    onZoomChange,
    onPinnedChange,
    onHover,
  } = props

  const is3d = mode === "3d"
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
        .lerp(fitDirection(), eased)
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

  /**
   * Pins are layout *constraints*, so they are applied to the simulation's
   * own `fx`/`fy`/`fz` and the layout is reheated -- the rest of the graph
   * then settles around them. Overriding drawn positions instead would leave
   * the simulation working from coordinates the user can see are wrong. The
   * third axis is the only thing 3D adds here.
   */
  useEffect(() => {
    const wanted = new Set(pinnedIds)
    pinnedRef.current = wanted
    let changed = false
    for (const node of data.nodes) {
      if (wanted.has(node.id)) {
        if (node.fx === undefined) {
          node.fx = node.x ?? 0
          node.fy = node.y ?? 0
          node.fz = node.z ?? 0
          changed = true
        }
      } else if (node.fx !== undefined) {
        node.fx = undefined
        node.fy = undefined
        node.fz = undefined
        changed = true
      }
    }
    if (!changed) return
    onSettledChange(false)
    graphRef.current?.d3ReheatSimulation()
  }, [pinnedIds, data, onSettledChange])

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
      const elementClass = elementClasses.get(node.id)
      if (elementClass) {
        return palette.elementClass[elementClass] ?? palette.fallback
      }
      return palette.node[node.type] ?? palette.fallback
    },
    [palette, selectedId, highlight, elementClasses],
  )

  const nodeVal = useCallback(
    (node: SceneNode) => {
      let value = 1
      if (node.id === selectedId) value = 9
      // The container every step hangs off, so it reads as the anchor.
      else if (node.type === "Process") value = 6
      else if (selectedId && highlight.nodeIds.has(node.id)) value = 2.5
      if (!is3d) return value
      // Scale by degree in 3D only: it is a depth/structure cue that keeps
      // hubs legible while the camera turns, and the 2D reading view is
      // better off uniform (task 0050 prefers readability in the default).
      return value * (1 + Math.log1p(degrees.get(node.id) ?? 0) * 0.6)
    },
    [selectedId, highlight, is3d, degrees],
  )

  /**
   * The world radius `r3f-forcegraph` draws a node at.
   *
   * `three-forcegraph` draws each node as `SphereGeometry(cbrt(val) *
   * nodeRelSize)`, so `nodeRelSize` is the radius at unit value. The formula is
   * repeated here rather than approximated because `layout().minSurfaceGap` --
   * how close two node *surfaces* come -- is meaningless if it disagrees with
   * what is drawn, and the camera fit reserves room for what is drawn.
   */
  const relSize = is3d ? NODE_REL_SIZE_3D : 4
  const nodeRadius = useCallback(
    (node: SceneNode) => Math.cbrt(nodeVal(node)) * relSize,
    [nodeVal, relSize],
  )

  /**
   * Install the layout forces (task 0059).
   *
   * 3D only, deliberately. 2D is a flat reading view nobody has complained
   * about, and changing both at once is how the 2D/3D divergence in tasks
   * 0053–0055 started.
   */
  // Read by the introspection helper, which must not re-register whenever a
  // hover changes `nodeVal`'s identity -- tearing `window.__ariadneGraph` down
  // and rebuilding it mid-measurement is how a spec sees `undefined`.
  const nodeRadiusRef = useRef(nodeRadius)
  nodeRadiusRef.current = nodeRadius

  useEffect(() => {
    const graph = graphRef.current
    if (!graph || !is3d) return
    const forces = layoutForces(data.nodes, edges, { spineIds, anchors })
    for (const [name, force] of Object.entries(forces)) {
      graph.d3Force(name, force as never)
    }
    graph.d3ReheatSimulation()
  }, [is3d, data, edges, spineIds, anchors])

  const nodeThreeObject = useCallback(
    (node: SceneNode) => {
      if (!showLabels) return null as unknown as Object3D
      const dimmed = Boolean(selectedId) && !highlight.nodeIds.has(node.id)
      // Sprites are billboards, so labels face the camera in 3D for free --
      // which is the property 3D needs and 2D never exercised.
      const sprite = makeLabelSprite(
        shortLabel(node.label || node.id),
        dimmed ? palette.dim : palette.foreground,
        6,
      )
      // Just clear of the sphere. In 3D that radius is a layout-scale number
      // (see NODE_RADIUS), so a fixed offset would bury the label inside it.
      sprite.position.set(
        0,
        is3d ? nodeRadius(node) + 5 : nodeVal(node) ** (1 / 3) * 4 + 3.5,
        0,
      )
      return sprite
    },
    [showLabels, palette, selectedId, highlight, nodeVal, nodeRadius, is3d],
  )

  const linkColor = useCallback(
    (link: SceneLink) => {
      if (!selectedId) return palette.edge
      return highlight.edgeKeys.has(link.key) ? palette.highlight : palette.dim
    },
    [palette, selectedId, highlight],
  )

  const curvatures = useMemo(() => edgeCurvatures(edges), [edges])

  const linkCurvature = useCallback(
    (link: SceneLink) => (is3d ? (curvatures.get(link.key) ?? 0) : 0),
    [curvatures, is3d],
  )

  const linkWidth = useCallback(
    (link: SceneLink) => {
      const highlighted =
        Boolean(selectedId) && highlight.edgeKeys.has(link.key)
      if (!is3d) return highlighted ? 1.4 : 0.5
      // Thicker in 3D: a tube catches the lighting and reads as a solid
      // strand, where a hairline disappears the moment it turns edge-on.
      return highlighted ? 2.2 : 0.9
    },
    [selectedId, highlight, is3d],
  )

  const fitToGraph = useCallback(() => {
    const bbox = graphRef.current?.getGraphBbox()
    if (!bbox) return
    // The drawn box and the node positions inside it: the fit needs both, and
    // what separates them is the room the labels take (see `fitCamera`).
    const points = data.nodes
      .filter((node) => node.x !== undefined)
      .map(positionOf)
    fitCamera(mode, camera, rig.current, size, bbox as Bbox, points)
    onZoomChange(rig.current.zoom)
    updateFog()
    invalidate()
  }, [mode, camera, size, data, invalidate, onZoomChange, updateFog])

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
    dirtyUntil.current = performance.now() + 200
    invalidate()
  }, [invalidate])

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
          from: introPose(rig.current),
        }
        invalidate()
        return
      }
    }
    onSettledChange(true)
    invalidate()
  }, [fitToGraph, onSettledChange, invalidate, is3d, reducedMotion])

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
          graphRef.current?.d3ReheatSimulation()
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
          const screenX = (projected.x * 0.5 + 0.5) * size.width
          const screenY = (-projected.y * 0.5 + 0.5) * size.height
          // ...and nothing of the app's own chrome is on top of it. The legend
          // floats over the canvas, so a node that projects underneath it is
          // frontmost in the scene and still unclickable: a pointer event at
          // that point goes to the legend. Which node that hits is pure layout
          // luck, so without this a spec's click silently toggled a node type
          // instead of selecting anything.
          const box = domElement.getBoundingClientRect()
          const onTop = document.elementFromPoint(
            box.left + screenX,
            box.top + screenY,
          )
          if (onTop !== domElement) continue
          return { id: node.id, screenX, screenY }
        }
        return null
      },
      nodePosition: (id: string) => {
        const node = data.nodes.find((candidate) => candidate.id === id)
        if (!node) return null
        const { x, y, z } = positionOf(node)
        return { x, y, z }
      },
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
       * What "looks sorted" means as numbers (task 0059).
       *
       * The 0053–0057 sequence produced five tasks where every check passed and
       * the owner disliked the result, because nothing measured the property
       * actually being complained about. These are that property:
       *
       * - `edgeLengthCv` -- the coefficient of variation of edge length. This is
       *   "normalise the edge lengths" stated so it can be falsified. 0 means
       *   every edge is identical; the stock layout is far from it.
       * - `minSurfaceGap` -- the closest approach between two node *surfaces*,
       *   not centres. Negative means spheres interpenetrate, which is the
       *   hairball's most visible symptom and what the collision force exists
       *   to prevent.
       */
      layout: () => {
        const byId = new Map(data.nodes.map((node) => [node.id, node]))
        const lengths: number[] = []
        for (const link of data.links) {
          const a =
            typeof link.source === "string"
              ? byId.get(link.source)
              : link.source
          const b =
            typeof link.target === "string"
              ? byId.get(link.target)
              : link.target
          if (!a || !b || a.x === undefined || b.x === undefined) continue
          lengths.push(positionOf(a).distanceTo(positionOf(b)))
        }
        const mean =
          lengths.reduce((sum, n) => sum + n, 0) / (lengths.length || 1)
        const variance =
          lengths.reduce((sum, n) => sum + (n - mean) ** 2, 0) /
          (lengths.length || 1)

        let minSurfaceGap = Number.POSITIVE_INFINITY
        const placed = data.nodes.filter((node) => node.x !== undefined)
        for (let i = 0; i < placed.length; i += 1) {
          for (let j = i + 1; j < placed.length; j += 1) {
            const gap =
              positionOf(placed[i]).distanceTo(positionOf(placed[j])) -
              nodeRadiusRef.current(placed[i]) -
              nodeRadiusRef.current(placed[j])
            minSurfaceGap = Math.min(minSurfaceGap, gap)
          }
        }

        return {
          edgeLengths: lengths,
          edgeLengthCv: mean > 0 ? Math.sqrt(variance) / mean : 0,
          minSurfaceGap: Number.isFinite(minSurfaceGap) ? minSurfaceGap : 0,
        }
      },
    }
    return () => {
      window.__ariadneGraph = undefined
    }
  }, [data, camera, size, raycaster, scene, domElement])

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
        // A curve in 3D separates edges that would otherwise be drawn on top
        // of one another -- and *only* those (task 0060). A flat 0.12 on every
        // link bowed a spine whose job is to read as a straight sequence,
        // while separating nothing: no node pair in the gold graph carries two
        // edges. See `edgeCurvatures`. No moving link particles either: they
        // look alive and never stop, which is the one thing this view may not
        // do.
        linkCurvature={linkCurvature}
        linkDirectionalArrowLength={is3d ? 4 : 3}
        linkDirectionalArrowRelPos={1}
        linkDirectionalArrowColor={linkColor}
        warmupTicks={reducedMotion ? 400 : 0}
        cooldownTicks={reducedMotion ? 0 : Number.POSITIVE_INFINITY}
        // 3D converges much faster now that collision does the spacing:
        // measured max per-frame travel decays 110 -> 20 -> 8 -> 3 -> 1 world
        // units over the first 2.5 s and is imperceptible after that, but the
        // engine used to keep ticking to 6 s and only then report `settled`.
        // Those last seconds moved nothing and merely delayed the fit, which
        // is the "it keeps moving" half of task 0057.
        cooldownTime={reducedMotion ? 0 : is3d ? 2500 : 6000}
        // Settle deliberately, and end. The stock 0.0228 decay with a
        // collision force takes far longer than it needs to on a graph this
        // size, and a long tail of imperceptible motion is what task 0057 was
        // filed about. Higher decay plus a higher alphaMin stops the
        // simulation while it is still moving visibly, rather than crawling.
        d3AlphaDecay={is3d ? 0.045 : 0.0228}
        d3AlphaMin={is3d ? 0.008 : 0}
        d3VelocityDecay={is3d ? 0.45 : 0.4}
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
