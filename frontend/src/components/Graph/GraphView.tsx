import { useQuery } from "@tanstack/react-query"
import {
  AlertTriangle,
  Box,
  Layers,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Share2,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"

import { type GraphNode, GraphService } from "@/client"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { GraphMode } from "./camera"
import { useGraphPalette } from "./colors"
import { sequenceRanks, treeLayout } from "./forces"
import { GraphScene } from "./GraphScene"
import { Legend, NODE_TYPE_ORDER, NodeTypeSwatch } from "./legend"
import {
  ALL_PROCESSES,
  countByType,
  DEFAULT_HIDDEN_TYPES,
  decisionDependencies,
  hideTypes,
  landscapeGraph,
  neighborhood,
  processOptions,
  SPINE_TYPES,
  scopeToProcess,
  spineGraph,
} from "./model"
import { NodeDetail } from "./NodeDetail"

const PROCESS_KEY = "ariadne.graph.process"
const VIEW_KEY = "ariadne.graph.view"
const MODE_KEY = "ariadne.graph.mode"
const MAXIMISED_KEY = "ariadne.graph.maximised"
const LEFT_PANEL_KEY = "ariadne.graph.panel.left"
const RIGHT_PANEL_KEY = "ariadne.graph.panel.right"

function useStoredState(storage: Storage, key: string, fallback: string) {
  const [value, setValue] = useState(() => storage.getItem(key) ?? fallback)
  useEffect(() => {
    storage.setItem(key, value)
  }, [storage, key, value])
  return [value, setValue] as const
}

function useSessionState(key: string, fallback: string) {
  return useStoredState(sessionStorage, key, fallback)
}

/**
 * 2D or 3D (task 0050).
 *
 * The default is 2D for a first-time visitor, on the narrow grounds that it
 * is the view task 0044 tuned for checking a fact against its evidence -- and
 * `localStorage`, not `sessionStorage`, because once the user has picked a
 * mode that is a standing preference rather than a property of one tab.
 */
function useGraphMode() {
  const [value, setValue] = useStoredState(localStorage, MODE_KEY, "2d")
  const mode: GraphMode = value === "3d" ? "3d" : "2d"
  return [mode, setValue] as const
}

/**
 * A remembered on/off choice about the *shape of the view* (task 0052).
 *
 * `localStorage` for the same reason the 2D/3D mode uses it: whether the
 * canvas is maximised and whether the panels are open is a standing
 * preference, not a property of one tab. Someone who has set up a demo view
 * wants to still have it after a reload.
 */
function useLayoutFlag(key: string, fallback: boolean) {
  const [value, setValue] = useStoredState(
    localStorage,
    key,
    fallback ? "1" : "0",
  )
  const on = value === "1"
  const set = useCallback(
    (next: boolean) => setValue(next ? "1" : "0"),
    [setValue],
  )
  return [on, set] as const
}

/** Physics animation is exactly what this media query is about. */
function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  )
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    const onChange = () => setReduced(media.matches)
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }, [])
  return reduced
}

function typeRank(type: string) {
  const index = NODE_TYPE_ORDER.indexOf(type)
  return index === -1 ? NODE_TYPE_ORDER.length : index
}

export function GraphView() {
  const palette = useGraphPalette()
  const reducedMotion = usePrefersReducedMotion()

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["graph"],
    queryFn: () => GraphService.readGraph(),
    retry: false,
  })

  const [processId, setProcessId] = useSessionState(PROCESS_KEY, ALL_PROCESSES)
  const [view, setView] = useSessionState(VIEW_KEY, "graph")
  const [mode, setMode] = useGraphMode()
  const [maximised, setMaximised] = useLayoutFlag(MAXIMISED_KEY, false)
  const [leftHidden, setLeftHidden] = useLayoutFlag(LEFT_PANEL_KEY, false)
  const [rightHidden, setRightHidden] = useLayoutFlag(RIGHT_PANEL_KEY, false)
  const [hidden, setHidden] = useState<Set<string>>(
    () => new Set(DEFAULT_HIDDEN_TYPES),
  )
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hovered, setHovered] = useState<GraphNode | null>(null)
  const [showLegend, setShowLegend] = useState(true)
  const [search, setSearch] = useState("")
  const [settled, setSettled] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pinned, setPinned] = useState<string[]>([])

  const processes = useMemo(() => (data ? processOptions(data) : []), [data])

  const scoped = useMemo(() => {
    if (!data) return { nodes: [], edges: [], sharedIds: new Set<string>() }
    if (view === "landscape") {
      const landscape = landscapeGraph(data)
      return { ...landscape, sharedIds: new Set<string>() }
    }
    return scopeToProcess(data, processId)
  }, [data, processId, view])

  const visible = useMemo(
    () =>
      view === "landscape"
        ? { nodes: scoped.nodes, edges: scoped.edges }
        : hideTypes(scoped, hidden),
    [scoped, hidden, view],
  )

  /**
   * The sphere's spine, and the details of the selection (task 0059).
   *
   * 3D only. The flat view is a reading surface where every node being present
   * is the point; the sphere is a *structured* view where showing a Role as a
   * peer of a Step was the thing that made it unreadable.
   */
  const spine = useMemo(
    () =>
      mode === "3d"
        ? spineGraph(visible, selectedId)
        : { ...visible, anchors: new Map<string, string>() },
    [mode, visible, selectedId],
  )
  const spineIds = useMemo(
    () =>
      new Set(
        spine.nodes
          .filter((node) => SPINE_TYPES.has(node.type))
          .map((n) => n.id),
      ),
    [spine.nodes],
  )

  /**
   * What the selected `Decision` cannot be made without (task 0068).
   *
   * Computed from the one `/api/v1/graph` response like every other view here,
   * and pinned against `readiness.py` by a shared fixture -- see
   * `model.test.ts`. The scene colours these nodes by class; the detail panel
   * lists them.
   */
  const dependencies = useMemo(() => {
    const node = selectedId
      ? visible.nodes.find((candidate) => candidate.id === selectedId)
      : undefined
    if (node?.type !== "Decision") return null
    return decisionDependencies(visible, node.id)
  }, [visible, selectedId])

  const elementClasses = useMemo(
    () =>
      new Map(
        (dependencies?.elements ?? []).map((element) => [
          element.element_id,
          element.element_class,
        ]),
      ),
    [dependencies],
  )

  /**
   * Positions whose ancestry breaks the one-parent / no-cycle invariant.
   *
   * The layout may *rely* on the tree being a tree -- `validate` enforces it
   * (task 0063) -- but a graph that breaks it still has to draw, and drawing
   * it as though it were fine would be the quiet failure. So it is drawn as a
   * spanning forest and the breakage is said out loud.
   */
  const treeViolations = useMemo(
    () =>
      mode === "3d"
        ? treeLayout(
            spine.nodes.filter((node) => SPINE_TYPES.has(node.type)),
            spine.edges,
          ).violations
        : [],
    [mode, spine.nodes, spine.edges],
  )

  const counts = useMemo(() => countByType(scoped.nodes), [scoped.nodes])
  // Over `spine`, not `visible`: highlighting must agree with what is drawn,
  // or a selected step dims neighbours that are not on screen.
  const highlight = useMemo(
    () => neighborhood(spine, selectedId),
    [spine, selectedId],
  )

  // A different set of nodes is a different simulation, so let it run again.
  // Adjusting state during render (React's documented pattern for deriving
  // from changed inputs) rather than in an effect: an effect would let one
  // frame report the old layout as settled.
  const [lastVisible, setLastVisible] = useState(spine)
  if (lastVisible !== spine) {
    setLastVisible(spine)
    setSettled(false)
  }

  // Same reasoning for the mode: a different number of dimensions is a
  // different simulation, and the scene is rebuilt around a different camera.
  const [lastMode, setLastMode] = useState(mode)
  if (lastMode !== mode) {
    setLastMode(mode)
    setSettled(false)
  }

  /**
   * The node list, in **process order**.
   *
   * It used to be sorted by type and then alphabetically, which put "Create
   * replacement order" second and "Open RMA" fifth -- so clicking down the list
   * jumped around the graph at random while the sphere had them in sequence.
   * Two orderings of the same nodes, disagreeing, is worse than either.
   *
   * `sequenceRanks` is the same function the sphere layout places by, so the
   * list and the scene now walk the process the same way: reading down the list
   * moves the selection steadily from one pole to the other.
   *
   * It degrades correctly where there is no sequence to find -- the process
   * landscape has no `then` edges at all -- because with no ranks to
   * separate them it falls back to type, then label, which is what this did
   * before.
   *
   * It lists `spine`, not `visible`, for the same reason: a list offering nodes
   * that are not on the sphere is a list whose entries do nothing when clicked.
   */
  const nodeList = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const ranks = sequenceRanks(spine.nodes, spine.edges)
    return spine.nodes
      .filter(
        (node) =>
          !needle ||
          node.label.toLowerCase().includes(needle) ||
          node.id.toLowerCase().includes(needle),
      )
      .sort(
        (a, b) =>
          (ranks.get(a.id) ?? 0) - (ranks.get(b.id) ?? 0) ||
          typeRank(a.type) - typeRank(b.type) ||
          a.label.localeCompare(b.label),
      )
  }, [spine.nodes, spine.edges, search])

  const onToggleType = useCallback((type: string) => {
    setHidden((current) => {
      const next = new Set(current)
      if (!next.delete(type)) next.add(type)
      return next
    })
  }, [])

  const onSelect = useCallback(
    (id: string | null) => {
      if (view === "landscape" && id) {
        // Clicking a process in the landscape drills into it.
        setProcessId(id)
        setView("graph")
        setSelectedId(id)
        return
      }
      setSelectedId(id)
    },
    [view, setProcessId, setView],
  )

  // Escape leaves maximised mode: anyone who has used a full-screen view will
  // try it, and there is no other way out if the pointer is on the canvas.
  useEffect(() => {
    if (!maximised) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMaximised(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [maximised, setMaximised])

  const onTogglePin = useCallback((id: string) => {
    setPinned((current) =>
      current.includes(id)
        ? current.filter((pinnedId) => pinnedId !== id)
        : [...current, id],
    )
  }, [])

  const graphState = JSON.stringify({
    nodes: spine.nodes.length,
    edges: spine.edges.length,
    settled,
    reducedMotion,
    highlighted: selectedId ? highlight.nodeIds.size : 0,
    dimmedEdges: selectedId
      ? visible.edges.length - highlight.edgeKeys.size
      : 0,
    pinned,
    zoom,
    mode,
  })

  if (isPending) {
    return (
      <div className="grid gap-4" data-testid="graph-loading">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-[28rem] w-full" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <Alert variant="destructive" data-testid="graph-error">
        <AlertTriangle className="size-4" />
        <AlertTitle>The graph could not be loaded</AlertTitle>
        <AlertDescription className="grid gap-3">
          <span>
            The graph API did not answer. Check that the backend and its graph
            store are running, then try again.
          </span>
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  if (data.nodes.length === 0) {
    return (
      <Alert data-testid="graph-empty">
        <Layers className="size-4" />
        <AlertTitle>The graph is empty</AlertTitle>
        <AlertDescription>
          Nothing has been extracted into this graph yet. Run an extraction and
          this view will fill in.
        </AlertDescription>
      </Alert>
    )
  }

  return (
    /*
     * Maximised is a CSS layout, not the Fullscreen API (task 0052): it needs
     * no user gesture, behaves the same in every browser and under Playwright,
     * and leaves the app's own chrome addressable underneath rather than
     * handing the window to the compositor.
     */
    <div
      data-testid="graph-view"
      data-maximised={maximised}
      className={
        maximised
          ? "bg-background fixed inset-0 z-50 flex flex-col gap-2 p-3"
          : "flex flex-col gap-4"
      }
    >
      {/* The title and the description are the vertical space the maximised
          mode exists to reclaim, so they are what it drops. */}
      {!maximised && (
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Process graph</h1>
          <p className="text-muted-foreground">
            Every node and edge in the store. Select a node to see its
            neighbours and the evidence behind them.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Select value={processId} onValueChange={setProcessId}>
          <SelectTrigger className="w-72" data-testid="process-filter">
            <SelectValue placeholder="All processes" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROCESSES}>All processes</SelectItem>
            {processes.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.label} ({option.memberCount})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          variant={view === "landscape" ? "default" : "outline"}
          size="sm"
          data-testid="landscape-toggle"
          onClick={() => {
            setView(view === "landscape" ? "graph" : "landscape")
            setSelectedId(null)
          }}
        >
          <Share2 className="size-4" />
          Process landscape
        </Button>

        {/* The toggle *is* the answer to "when does 3D help" (task 0050):
            the boundary is genuinely hard to draw, so it is the user's call
            per graph rather than a heuristic on node count here. */}
        <Button
          variant={mode === "3d" ? "default" : "outline"}
          size="sm"
          data-testid="mode-toggle"
          aria-pressed={mode === "3d"}
          onClick={() => setMode(mode === "3d" ? "2d" : "3d")}
        >
          <Box className="size-4" />
          {mode === "3d" ? "3D" : "2D"}
        </Button>

        <Button
          variant="outline"
          size="sm"
          data-testid="legend-toggle"
          aria-pressed={showLegend}
          onClick={() => setShowLegend((current) => !current)}
        >
          <PanelRightClose className="size-4" />
          {showLegend ? "Hide legend" : "Show legend"}
        </Button>

        {/* The canvas is the product, so the control that gives it the whole
            window sits in the toolbar rather than behind a menu. With the
            panel state remembered, the demo view is two clicks the first time
            and one thereafter. */}
        <Button
          variant={maximised ? "default" : "outline"}
          size="sm"
          data-testid="maximise-toggle"
          aria-pressed={maximised}
          onClick={() => setMaximised(!maximised)}
        >
          {maximised ? (
            <Minimize2 className="size-4" />
          ) : (
            <Maximize2 className="size-4" />
          )}
          {maximised ? "Restore" : "Maximise"}
        </Button>

        {treeViolations.length > 0 && (
          <span
            data-testid="tree-violations"
            data-count={treeViolations.length}
            className="text-destructive text-sm"
            title={treeViolations.slice(0, 10).join(", ")}
          >
            {treeViolations.length} position
            {treeViolations.length === 1 ? "" : "s"} with broken ancestry
          </span>
        )}

        <span className="text-muted-foreground ml-auto text-sm tabular-nums">
          {spine.nodes.length} nodes / {spine.edges.length} edges
        </span>
      </div>

      {/* Flex rather than a grid so a collapsed panel is one width class on
          the panel itself; the canvas takes whatever is left. */}
      <div
        className={cn(
          "flex min-h-0 flex-col gap-4 lg:flex-row",
          maximised ? "flex-1" : "min-h-[34rem] lg:h-[calc(100vh-19rem)]",
        )}
      >
        <aside
          data-testid="graph-panel-left"
          data-collapsed={leftHidden}
          className={cn(
            "flex min-h-0 shrink-0 flex-col gap-2 rounded-lg border",
            leftHidden ? "lg:w-11" : "p-2 lg:w-60",
          )}
        >
          {leftHidden ? (
            <button
              type="button"
              data-testid="left-panel-toggle"
              aria-label="Show the node list"
              aria-expanded={false}
              onClick={() => setLeftHidden(false)}
              className="hover:bg-accent text-muted-foreground flex flex-1 flex-col items-center gap-2 rounded-lg p-2"
            >
              <PanelLeftOpen className="size-4 shrink-0" />
              <span className="hidden text-xs [writing-mode:vertical-rl] lg:inline">
                Nodes
              </span>
            </button>
          ) : (
            <>
              <div className="flex items-center gap-1">
                <Input
                  placeholder="Find a node…"
                  value={search}
                  data-testid="node-search"
                  onChange={(event) => setSearch(event.target.value)}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-testid="left-panel-toggle"
                  aria-label="Hide the node list"
                  aria-expanded={true}
                  onClick={() => setLeftHidden(true)}
                >
                  <PanelLeftClose className="size-4" />
                </Button>
              </div>
              <ul className="min-h-0 flex-1 overflow-y-auto text-sm">
                {nodeList.map((node) => (
                  <li key={node.id}>
                    <button
                      type="button"
                      data-testid="node-list-item"
                      data-node-type={node.type}
                      data-selected={node.id === selectedId}
                      data-related={
                        selectedId !== null &&
                        node.id !== selectedId &&
                        highlight.nodeIds.has(node.id)
                      }
                      onClick={() => onSelect(node.id)}
                      className="hover:bg-accent data-[selected=true]:bg-accent flex w-full items-center gap-2 rounded px-1.5 py-1 text-left"
                    >
                      <NodeTypeSwatch type={node.type} />
                      <span className="truncate">{node.label}</span>
                    </button>
                  </li>
                ))}
                {nodeList.length === 0 && (
                  <li className="text-muted-foreground p-2 italic">
                    No nodes match.
                  </li>
                )}
              </ul>
            </>
          )}
        </aside>

        <div
          className="bg-background relative min-h-[24rem] min-w-0 flex-1 overflow-hidden rounded-lg border"
          data-testid="graph-canvas"
          data-graph-state={graphState}
        >
          {/* Absolutely positioned so the renderer contributes no intrinsic
              width. three sizes the `<canvas>` in explicit pixels, which in
              normal flow becomes a min-content floor -- the layout could then
              only ever grow, and a panel re-opening would push the page wider
              instead of taking the space back. */}
          <div className="absolute inset-0">
            <GraphScene
              nodes={spine.nodes}
              edges={spine.edges}
              palette={palette}
              mode={mode}
              selectedId={selectedId}
              highlight={highlight}
              reducedMotion={reducedMotion}
              pinnedIds={pinned}
              spineIds={spineIds}
              anchors={spine.anchors ?? new Map()}
              elementClasses={elementClasses}
              settled={settled}
              onSelect={onSelect}
              onSettledChange={setSettled}
              onZoomChange={setZoom}
              onPinnedChange={setPinned}
              onHover={setHovered}
            />
          </div>

          {showLegend && (
            <div className="absolute top-2 right-2">
              <Legend
                counts={counts}
                hidden={view === "landscape" ? new Set() : hidden}
                onToggle={onToggleType}
              />
            </div>
          )}

          {visible.nodes.length === 0 && (
            <div className="text-muted-foreground pointer-events-none absolute inset-0 grid place-items-center text-sm">
              Nothing to show: every node is filtered out.
            </div>
          )}

          <div className="bg-card/80 text-muted-foreground pointer-events-none absolute bottom-2 left-2 max-w-[80%] truncate rounded border px-2 py-1 text-xs backdrop-blur">
            {hovered
              ? `${hovered.type} · ${hovered.label}`
              : mode === "3d"
                ? "Scroll to zoom · drag to orbit · shift-drag to pan · drag a node to pin it"
                : "Scroll to zoom · drag to pan · drag a node to pin it"}
          </div>
        </div>

        {/* Provenance is the trust boundary (CLAUDE.md), so this panel never
            disappears without leaving a labelled way back: collapsed, it is a
            rail that says "Evidence" and reopens on a click. */}
        <aside
          data-testid="graph-panel-right"
          data-collapsed={rightHidden}
          className={cn(
            "flex min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border",
            rightHidden ? "lg:w-11" : "lg:w-88",
          )}
        >
          {rightHidden ? (
            <button
              type="button"
              data-testid="right-panel-toggle"
              aria-label="Show the evidence panel"
              aria-expanded={false}
              onClick={() => setRightHidden(false)}
              className="hover:bg-accent text-muted-foreground flex flex-1 flex-col items-center gap-2 rounded-lg p-2"
            >
              <PanelRightOpen className="size-4 shrink-0" />
              <span className="hidden text-xs [writing-mode:vertical-rl] lg:inline">
                Evidence
              </span>
            </button>
          ) : (
            <>
              <div className="flex items-center gap-2 border-b px-2 py-1">
                <span className="text-muted-foreground text-xs tracking-wide uppercase">
                  Evidence
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  data-testid="right-panel-toggle"
                  aria-label="Hide the evidence panel"
                  aria-expanded={true}
                  onClick={() => setRightHidden(true)}
                >
                  <PanelRightClose className="size-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                {selectedId ? (
                  <NodeDetail
                    nodeId={selectedId}
                    dependencies={dependencies}
                    pinned={pinned.includes(selectedId)}
                    onSelect={onSelect}
                    onTogglePin={onTogglePin}
                  />
                ) : (
                  <div className="text-muted-foreground p-4 text-sm">
                    Select a node to see its facts and the evidence behind them.
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  )
}
