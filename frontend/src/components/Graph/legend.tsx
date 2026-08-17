import { nodeTypeVar } from "./colors"

/**
 * Schema order (app/ariadne/schema.py), not alphabetical: it reads as a story.
 * Tree layer, then DAG layer, then provenance -- the model's own layering
 * (docs/process-model.md §1).
 */
export const NODE_TYPE_ORDER = [
  "Process",
  "Step",
  "Decision",
  "DataElement",
  "Activity",
  "Role",
  "System",
  "Evidence",
]

export function NodeTypeSwatch({ type }: { type: string }) {
  return (
    <span
      className="inline-block size-3 shrink-0 rounded-full"
      // The colour is a theme token, resolved by the browser, so this stays
      // correct in both themes and changes with index.css alone.
      style={{ backgroundColor: `var(${nodeTypeVar(type)})` }}
      aria-hidden="true"
    />
  )
}

type LegendProps = {
  counts: Record<string, number>
  hidden: Set<string>
  onToggle: (type: string) => void
}

export function Legend({ counts, hidden, onToggle }: LegendProps) {
  const types = NODE_TYPE_ORDER.filter(
    (type) => counts[type] !== undefined || hidden.has(type),
  )
  return (
    <div
      className="bg-card/90 supports-[backdrop-filter]:bg-card/70 rounded-lg border p-2 text-xs shadow-sm backdrop-blur"
      data-testid="graph-legend"
    >
      <ul className="grid gap-0.5">
        {types.map((type) => {
          const isHidden = hidden.has(type)
          return (
            <li key={type}>
              <button
                type="button"
                data-testid={`legend-toggle-${type}`}
                data-hidden={isHidden}
                aria-pressed={!isHidden}
                onClick={() => onToggle(type)}
                className="hover:bg-accent flex w-full items-center gap-2 rounded px-1.5 py-1 text-left"
              >
                <NodeTypeSwatch type={type} />
                <span className={isHidden ? "text-muted-foreground/60" : ""}>
                  {type}
                </span>
                <span className="text-muted-foreground ml-auto tabular-nums">
                  {counts[type] ?? 0}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
