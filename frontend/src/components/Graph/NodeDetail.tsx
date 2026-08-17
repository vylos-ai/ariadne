import { useQueries, useQuery } from "@tanstack/react-query"
import { Pin, PinOff, X } from "lucide-react"

import { GraphService } from "@/client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ELEMENT_CLASS_VARS } from "./colors"
import { NodeTypeSwatch } from "./legend"
import type { DecisionDependencies } from "./model"

/**
 * The detail panel: what this node is, every fact it takes part in, and the
 * evidence behind them.
 *
 * This is the reason the view exists -- "let a human check every fact against
 * its evidence" -- so evidence is shown verbatim here rather than as an id to
 * go and look up.
 */

const DIRECTION_LABEL: Record<string, string> = {
  out: "→",
  in: "←",
}

function evidenceQueryOptions(id: string) {
  return {
    queryKey: ["graph", "evidence", id],
    queryFn: () => GraphService.readEvidence({ nodeId: id }),
    staleTime: 5 * 60_000,
  }
}

function EvidenceBody({ evidence }: { evidence: Record<string, unknown> }) {
  const entries = Object.entries(evidence).filter(([key]) => key !== "id")
  if (entries.length === 0) {
    return (
      <p className="text-muted-foreground italic">
        No stored content for this evidence node.
      </p>
    )
  }
  return (
    <dl className="grid gap-1">
      {entries.map(([key, value]) => (
        <div key={key} className="grid grid-cols-[6rem_1fr] gap-2">
          <dt className="text-muted-foreground truncate">{key}</dt>
          <dd className="whitespace-pre-wrap break-words">
            {typeof value === "string" ? value : JSON.stringify(value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

type Props = {
  nodeId: string
  /** For a `Decision`: what it cannot be made without. Null for anything else. */
  dependencies: DecisionDependencies | null
  pinned: boolean
  onSelect: (id: string | null) => void
  onTogglePin: (id: string) => void
}

/**
 * One data dependency, coloured by whether a system, a person, or nothing at
 * all holds it (docs/process-model.md §6).
 *
 * The colour comes from the same `--graph-*` token the 3D scene reads, so the
 * panel and the picture cannot disagree, and dark mode works for free.
 */
function ElementClassBadge({ elementClass }: { elementClass: string }) {
  return (
    <span
      data-testid="element-class"
      data-element-class={elementClass}
      className="rounded px-1.5 py-0.5 text-xs font-medium"
      style={{
        color: `var(${ELEMENT_CLASS_VARS[elementClass] ?? "--muted-foreground"})`,
        borderColor: `var(${ELEMENT_CLASS_VARS[elementClass] ?? "--muted-foreground"})`,
        borderWidth: 1,
      }}
    >
      {elementClass}
    </span>
  )
}

export function NodeDetail({
  nodeId,
  dependencies,
  pinned,
  onSelect,
  onTogglePin,
}: Props) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["graph", "node", nodeId],
    queryFn: () => GraphService.readNode({ nodeId }),
  })

  const evidenceIds = data?.node.evidence_ids ?? []
  const evidence = useQueries({
    queries: evidenceIds.map(evidenceQueryOptions),
  })

  if (isPending) {
    return (
      <div className="space-y-2 p-4" data-testid="node-detail">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="p-4 text-sm text-destructive" data-testid="node-detail">
        Could not load this node.
      </div>
    )
  }

  const { node, facts } = data
  const properties = Object.entries(node.properties ?? {}).filter(
    ([key]) => key !== "name",
  )

  return (
    <div
      className="flex h-full flex-col overflow-y-auto"
      data-testid="node-detail"
      data-node-id={node.id}
    >
      <div className="flex items-start gap-2 border-b p-4">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-2">
            <NodeTypeSwatch type={node.type} />
            <Badge variant="secondary">{node.type}</Badge>
          </div>
          <h2 className="text-base leading-snug font-semibold break-words">
            {node.label}
          </h2>
          <p className="text-muted-foreground font-mono text-xs break-all">
            {node.id}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={pinned ? "Unpin node" : "Pin node"}
          data-testid="pin-node"
          onClick={() => onTogglePin(node.id)}
        >
          {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Close details"
          onClick={() => onSelect(null)}
        >
          <X className="size-4" />
        </Button>
      </div>

      {properties.length > 0 && (
        <section className="border-b p-4 text-sm">
          <h3 className="text-muted-foreground mb-2 text-xs tracking-wide uppercase">
            Properties
          </h3>
          <dl className="grid gap-1">
            {properties.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[6rem_1fr] gap-2">
                <dt className="text-muted-foreground truncate">{key}</dt>
                <dd className="break-words">
                  {typeof value === "string" ? value : JSON.stringify(value)}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {dependencies && (
        <section className="border-b p-4 text-sm" data-testid="depends-on">
          <h3 className="text-muted-foreground mb-2 text-xs tracking-wide uppercase">
            Depends on ({dependencies.elements.length})
          </h3>
          <ul className="grid gap-1">
            {dependencies.elements.map((element) => (
              <li key={element.element_id} data-testid="dependency-item">
                <button
                  type="button"
                  className="hover:bg-accent flex w-full items-center gap-2 rounded px-1 py-1 text-left"
                  onClick={() => onSelect(element.element_id)}
                >
                  <ElementClassBadge elementClass={element.element_class} />
                  <span className="break-words">{element.element_id}</span>
                </button>
              </li>
            ))}
            {dependencies.elements.length === 0 && (
              <li className="text-muted-foreground italic">
                No predicate recorded: this decision reads nothing the graph
                knows about.
              </li>
            )}
          </ul>
        </section>
      )}

      <section className="border-b p-4 text-sm">
        <h3 className="text-muted-foreground mb-2 text-xs tracking-wide uppercase">
          Facts ({facts.length})
        </h3>
        <ul className="grid gap-1">
          {facts.map((fact) => (
            <li
              key={`${fact.edge_type}-${fact.direction}-${fact.neighbor_id}`}
              data-testid="fact-item"
            >
              <button
                type="button"
                className="hover:bg-accent flex w-full items-baseline gap-2 rounded px-1 py-1 text-left"
                onClick={() => onSelect(fact.neighbor_id)}
              >
                <span className="text-muted-foreground shrink-0 font-mono text-xs">
                  {DIRECTION_LABEL[fact.direction] ?? fact.direction}{" "}
                  {fact.edge_type}
                </span>
                <span className="break-words">{fact.neighbor_label}</span>
              </button>
            </li>
          ))}
          {facts.length === 0 && (
            <li className="text-muted-foreground italic">
              No relationships recorded.
            </li>
          )}
        </ul>
      </section>

      <section className="p-4 text-sm">
        <h3 className="text-muted-foreground mb-2 text-xs tracking-wide uppercase">
          Evidence ({evidenceIds.length})
        </h3>
        {evidenceIds.length === 0 && (
          <p className="text-muted-foreground italic">
            {node.is_evidence
              ? "This node is itself a piece of evidence."
              : "Ungrounded: no evidence recorded for this node."}
          </p>
        )}
        <ul className="grid gap-3">
          {evidenceIds.map((id, index) => {
            const query = evidence[index]
            return (
              <li
                key={id}
                data-testid="evidence-item"
                className="bg-muted/50 rounded-md border p-3"
              >
                <p className="text-muted-foreground mb-1 font-mono text-xs break-all">
                  {id}
                </p>
                {query?.isPending && <Skeleton className="h-10 w-full" />}
                {query?.isError && (
                  <p className="text-destructive">
                    Could not load this evidence.
                  </p>
                )}
                {query?.data && (
                  <EvidenceBody
                    evidence={query.data as unknown as Record<string, unknown>}
                  />
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
