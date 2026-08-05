import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, Layers, PanelRightClose, Share2 } from "lucide-react"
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
import { useGraphPalette } from "./colors"
import { GraphScene } from "./GraphScene"
import { Legend, NODE_TYPE_ORDER, NodeTypeSwatch } from "./legend"
import {
  ALL_PROCESSES,
  countByType,
  DEFAULT_HIDDEN_TYPES,
  hideTypes,
  landscapeGraph,
  neighborhood,
  processOptions,
  scopeToProcess,
} from "./model"
import { NodeDetail } from "./NodeDetail"

const PROCESS_KEY = "ariadne.graph.process"
const VIEW_KEY = "ariadne.graph.view"

function useSessionState(key: string, fallback: string) {
  const [value, setValue] = useState(
    () => sessionStorage.getItem(key) ?? fallback,
  )
  useEffect(() => {
    sessionStorage.setItem(key, value)
  }, [key, value])
  return [value, setValue] as const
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

  const counts = useMemo(() => countByType(scoped.nodes), [scoped.nodes])
  const highlight = useMemo(
    () => neighborhood(visible, selectedId),
    [visible, selectedId],
  )

  // A different set of nodes is a different simulation, so let it run again.
  // Adjusting state during render (React's documented pattern for deriving
  // from changed inputs) rather than in an effect: an effect would let one
  // frame report the old layout as settled.
  const [lastVisible, setLastVisible] = useState(visible)
  if (lastVisible !== visible) {
    setLastVisible(visible)
    setSettled(false)
  }

  const nodeList = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return visible.nodes
      .filter(
        (node) =>
          !needle ||
          node.label.toLowerCase().includes(needle) ||
          node.id.toLowerCase().includes(needle),
      )
      .sort(
        (a, b) =>
          typeRank(a.type) - typeRank(b.type) || a.label.localeCompare(b.label),
      )
  }, [visible.nodes, search])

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

  const onTogglePin = useCallback((id: string) => {
    setPinned((current) =>
      current.includes(id)
        ? current.filter((pinnedId) => pinnedId !== id)
        : [...current, id],
    )
  }, [])

  const graphState = JSON.stringify({
    nodes: visible.nodes.length,
    edges: visible.edges.length,
    settled,
    reducedMotion,
    highlighted: selectedId ? highlight.nodeIds.size : 0,
    dimmedEdges: selectedId
      ? visible.edges.length - highlight.edgeKeys.size
      : 0,
    pinned,
    zoom,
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
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Process graph</h1>
        <p className="text-muted-foreground">
          Every node and edge in the store. Select a node to see its neighbours
          and the evidence behind them.
        </p>
      </div>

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

        <span className="text-muted-foreground ml-auto text-sm tabular-nums">
          {visible.nodes.length} nodes / {visible.edges.length} edges
        </span>
      </div>

      <div className="grid min-h-[34rem] gap-4 lg:h-[calc(100vh-19rem)] lg:grid-cols-[15rem_1fr_22rem]">
        <aside className="flex min-h-0 flex-col gap-2 rounded-lg border p-2">
          <Input
            placeholder="Find a node…"
            value={search}
            data-testid="node-search"
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul className="min-h-0 flex-1 overflow-y-auto text-sm">
            {nodeList.map((node) => (
              <li key={node.id}>
                <button
                  type="button"
                  data-testid="node-list-item"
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
        </aside>

        <div
          className="bg-background relative min-h-[24rem] overflow-hidden rounded-lg border"
          data-testid="graph-canvas"
          data-graph-state={graphState}
        >
          <GraphScene
            nodes={visible.nodes}
            edges={visible.edges}
            palette={palette}
            selectedId={selectedId}
            highlight={highlight}
            reducedMotion={reducedMotion}
            pinnedIds={pinned}
            settled={settled}
            onSelect={onSelect}
            onSettledChange={setSettled}
            onZoomChange={setZoom}
            onPinnedChange={setPinned}
            onHover={setHovered}
          />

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
              : "Scroll to zoom · drag to pan · drag a node to pin it"}
          </div>
        </div>

        <aside className="min-h-0 overflow-hidden rounded-lg border">
          {selectedId ? (
            <NodeDetail
              nodeId={selectedId}
              pinned={pinned.includes(selectedId)}
              onSelect={onSelect}
              onTogglePin={onTogglePin}
            />
          ) : (
            <div className="text-muted-foreground p-4 text-sm">
              Select a node to see its facts and the evidence behind them.
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
