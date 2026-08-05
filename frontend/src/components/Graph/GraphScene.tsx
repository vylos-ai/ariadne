import { Canvas, useFrame, useThree } from "@react-three/fiber"
import R3fForceGraph, { type GraphMethods } from "r3f-forcegraph"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { type Object3D, type OrthographicCamera, Vector2 } from "three"

import type { GraphEdge, GraphNode } from "@/client"
import type { GraphPalette } from "./colors"
import { makeLabelSprite, shortLabel } from "./labels"
import { edgeKey, type Neighborhood } from "./model"

/**
 * The graph scene. We own the canvas, camera, lighting, materials and
 * interaction; `r3f-forcegraph`'s only job is turning a force layout into
 * meshes (task 0043's Decision). That is why the camera controls below are
 * hand-written rather than inherited from an all-in-one renderer -- and why
 * swapping in `react-force-graph` would undo the point of the choice.
 *
 * 2D is a *setting*, not a rewrite: `numDimensions={2}` plus the orthographic
 * camera here. A 3D mode is those two lines and orbit controls.
 */

/** Above this many nodes, per-node text stops being readable anyway. */
const LABEL_LIMIT = 250
const MIN_ZOOM = 0.15
const MAX_ZOOM = 40
/** Pointer travel (px) past which a press is a drag, not a click. */
const DRAG_SLOP = 3

export type SceneNode = GraphNode & {
  x?: number
  y?: number
  fx?: number
  fy?: number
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
 * WebGL canvas through the DOM. Deliberately narrow: node positions and their
 * screen projection, so a spec can drive a real drag instead of faking one.
 */
declare global {
  interface Window {
    __ariadneGraph?: {
      firstNode(): { id: string; screenX: number; screenY: number } | null
      nodePosition(id: string): { x: number; y: number } | null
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
 * Stable node objects across re-filters.
 *
 * The force layout writes `x`/`y`/`fx`/`fy` onto the very objects it is
 * handed, so reusing them per id is what keeps a filter change from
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
}

function Scene(props: SceneProps) {
  const {
    nodes,
    edges,
    palette,
    selectedId,
    highlight,
    reducedMotion,
    pinnedIds,
    onSelect,
    onSettledChange,
    onZoomChange,
    onPinnedChange,
    onHover,
  } = props

  const graphRef = useRef<GraphMethods<SceneNode, SceneLink> | undefined>(
    undefined,
  )
  const data = useSceneGraph(nodes, edges)
  const [dragging, setDragging] = useState(false)
  const camera = useThree((state) => state.camera) as OrthographicCamera
  const size = useThree((state) => state.size)
  const domElement = useThree((state) => state.gl.domElement)
  const invalidate = useThree((state) => state.invalidate)
  const raycaster = useThree((state) => state.raycaster)
  const scene = useThree((state) => state.scene)

  const pinnedRef = useRef<Set<string>>(new Set())
  /** The node under the current press, from our own raycast on pointerdown. */
  const pendingNode = useRef<SceneNode | null>(null)
  const suppressClick = useRef(false)
  const userMovedCamera = useRef(false)
  const shouldFit = useRef(true)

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

  useFrame(() => {
    graphRef.current?.tickFrame()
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
   * own `fx`/`fy` and the layout is reheated -- the rest of the graph then
   * settles around them. Overriding drawn positions instead would leave the
   * simulation working from coordinates the user can see are wrong.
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
          changed = true
        }
      } else if (node.fx !== undefined) {
        node.fx = undefined
        node.fy = undefined
        changed = true
      }
    }
    if (!changed) return
    onSettledChange(false)
    graphRef.current?.d3ReheatSimulation()
  }, [pinnedIds, data, onSettledChange])

  const showLabels = data.nodes.length <= LABEL_LIMIT

  const nodeColor = useCallback(
    (node: SceneNode) => {
      if (node.id === selectedId) return palette.highlight
      if (selectedId && !highlight.nodeIds.has(node.id)) return palette.dim
      return palette.node[node.type] ?? palette.fallback
    },
    [palette, selectedId, highlight],
  )

  const nodeVal = useCallback(
    (node: SceneNode) => {
      if (node.id === selectedId) return 9
      // The container every step hangs off, so it reads as the anchor.
      if (node.type === "Process") return 6
      if (selectedId && highlight.nodeIds.has(node.id)) return 2.5
      return 1
    },
    [selectedId, highlight],
  )

  const nodeThreeObject = useCallback(
    (node: SceneNode) => {
      if (!showLabels) return null as unknown as Object3D
      const dimmed = Boolean(selectedId) && !highlight.nodeIds.has(node.id)
      const sprite = makeLabelSprite(
        shortLabel(node.label || node.id),
        dimmed ? palette.dim : palette.foreground,
        6,
      )
      sprite.position.set(0, nodeVal(node) ** (1 / 3) * 4 + 3.5, 0)
      return sprite
    },
    [showLabels, palette, selectedId, highlight, nodeVal],
  )

  const linkColor = useCallback(
    (link: SceneLink) => {
      if (!selectedId) return palette.edge
      return highlight.edgeKeys.has(link.key) ? palette.highlight : palette.dim
    },
    [palette, selectedId, highlight],
  )

  const linkWidth = useCallback(
    (link: SceneLink) =>
      selectedId && highlight.edgeKeys.has(link.key) ? 1.4 : 0.5,
    [selectedId, highlight],
  )

  const fitToGraph = useCallback(() => {
    const bbox = graphRef.current?.getGraphBbox()
    if (!bbox) return
    const width = Math.max(bbox.x[1] - bbox.x[0], 1)
    const height = Math.max(bbox.y[1] - bbox.y[0], 1)
    camera.position.set(
      (bbox.x[0] + bbox.x[1]) / 2,
      (bbox.y[0] + bbox.y[1]) / 2,
      camera.position.z,
    )
    const zoom = Math.min(size.width / width, size.height / height) * 0.82
    camera.zoom = Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM)
    camera.updateProjectionMatrix()
    onZoomChange(camera.zoom)
    invalidate()
  }, [camera, size, invalidate, onZoomChange])

  /** The meshes have finished rebuilding: paint them. */
  const handleFinishUpdate = useCallback(() => {
    dirtyUntil.current = performance.now() + 200
    invalidate()
  }, [invalidate])

  const handleEngineStop = useCallback(() => {
    if (shouldFit.current && !userMovedCamera.current) {
      shouldFit.current = false
      fitToGraph()
    }
    onSettledChange(true)
    invalidate()
  }, [fitToGraph, onSettledChange, invalidate])

  // Selection, palette and filters all change what the meshes look like.
  // Deliberately dependency-free: any render can be the one that did.
  useEffect(() => {
    dirtyUntil.current = performance.now() + 600
    invalidate()
  })

  // ---- camera + drag interaction (ours, not the library's) ---------------
  useEffect(() => {
    const drag = {
      mode: "none" as "none" | "pan" | "node",
      node: null as SceneNode | null,
      pointerX: 0,
      pointerY: 0,
      worldX: 0,
      worldY: 0,
      camX: 0,
      camY: 0,
      moved: 0,
      down: false,
    }

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const next = camera.zoom * Math.exp(-event.deltaY * 0.0015)
      camera.zoom = Math.min(Math.max(next, MIN_ZOOM), MAX_ZOOM)
      camera.updateProjectionMatrix()
      userMovedCamera.current = true
      onZoomChange(camera.zoom)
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
      pendingNode.current = hits.length > 0 ? nodeOf(hits[0].object) : null

      drag.down = true
      drag.moved = 0
      drag.pointerX = event.clientX
      drag.pointerY = event.clientY
      drag.camX = camera.position.x
      drag.camY = camera.position.y
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!drag.down) return
      const dx = event.clientX - drag.pointerX
      const dy = event.clientY - drag.pointerY
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy))
      if (drag.moved < DRAG_SLOP) return

      if (drag.mode === "none") {
        const node = pendingNode.current
        if (node) {
          drag.mode = "node"
          drag.node = node
          drag.worldX = node.x ?? 0
          drag.worldY = node.y ?? 0
          node.fx = drag.worldX
          node.fy = drag.worldY
          onPinnedChange([...new Set([...pinnedRef.current, node.id])])
          onSettledChange(false)
          setDragging(true)
          graphRef.current?.d3ReheatSimulation()
        } else {
          drag.mode = "pan"
        }
      }

      if (drag.mode === "node" && drag.node) {
        drag.node.fx = drag.worldX + dx / camera.zoom
        drag.node.fy = drag.worldY - dy / camera.zoom
      } else if (drag.mode === "pan") {
        camera.position.x = drag.camX - dx / camera.zoom
        camera.position.y = drag.camY + dy / camera.zoom
        userMovedCamera.current = true
      }
      invalidate()
    }

    const onPointerUp = () => {
      if (drag.mode === "node") setDragging(false)
      suppressClick.current = drag.moved >= DRAG_SLOP
      drag.mode = "none"
      drag.node = null
      drag.down = false
      pendingNode.current = null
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
    window.__ariadneGraph = {
      firstNode: () => {
        const node = data.nodes.find((candidate) => candidate.x !== undefined)
        if (!node) return null
        const ndcX =
          ((node.x ?? 0) - camera.position.x) * camera.zoom * (2 / size.width)
        const ndcY =
          ((node.y ?? 0) - camera.position.y) * camera.zoom * (2 / size.height)
        return {
          id: node.id,
          screenX: (ndcX * 0.5 + 0.5) * size.width,
          screenY: (-ndcY * 0.5 + 0.5) * size.height,
        }
      },
      nodePosition: (id: string) => {
        const node = data.nodes.find((candidate) => candidate.id === id)
        return node ? { x: node.x ?? 0, y: node.y ?? 0 } : null
      },
    }
    return () => {
      window.__ariadneGraph = undefined
    }
  }, [data, camera, size])

  return (
    <>
      {/* Flat, even lighting: this is a 2D reading view, not a 3D scene, so
          shading would only add ambiguity to the node colours. */}
      <ambientLight intensity={3} />
      <R3fForceGraph<SceneNode, SceneLink>
        ref={graphRef}
        graphData={data}
        numDimensions={2}
        nodeId="id"
        nodeRelSize={4}
        nodeColor={nodeColor}
        nodeVal={nodeVal}
        nodeOpacity={1}
        nodeResolution={12}
        nodeThreeObject={nodeThreeObject}
        nodeThreeObjectExtend={true}
        linkColor={linkColor}
        linkWidth={linkWidth}
        linkOpacity={0.9}
        linkDirectionalArrowLength={3}
        linkDirectionalArrowRelPos={1}
        linkDirectionalArrowColor={linkColor}
        warmupTicks={reducedMotion ? 400 : 0}
        cooldownTicks={reducedMotion ? 0 : Number.POSITIVE_INFINITY}
        cooldownTime={reducedMotion ? 0 : 6000}
        d3AlphaTarget={dragging ? 0.3 : 0}
        onEngineStop={handleEngineStop}
        onFinishUpdate={handleFinishUpdate}
        onNodeClick={(node) => {
          if (suppressClick.current) return
          onSelect(node.id === selectedId ? null : node.id)
        }}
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
  return (
    <Canvas
      // Stop rendering once the layout settles: a simulation that never
      // stops burns GPU for no new information.
      frameloop={settled ? "demand" : "always"}
      orthographic
      camera={{ position: [0, 0, 1000], zoom: 3, near: 0.1, far: 4000 }}
      gl={{ antialias: true }}
      style={{ touchAction: "none" }}
    >
      <color attach="background" args={[props.palette.background]} />
      <Scene {...props} />
    </Canvas>
  )
}
