import { useEffect, useState } from "react"

/**
 * Theme tokens -> three.js colours.
 *
 * The renderer needs concrete colours (three's `Color` parses hex/rgb, not
 * `oklch()`), but hardcoding any is a review WARNING in this repo and would
 * break the dark theme. So the palette is declared once in `index.css` as
 * `--graph-*` custom properties and resolved here against the live computed
 * style. Changing a token changes the graph; nothing else needs touching.
 */

/**
 * CSS custom property backing each `NodeType` in app/ariadne/schema.py.
 *
 * Exactly the eight types of the tree-over-DAG model (docs/process-model.md
 * §1) -- tree, then DAG, then provenance. A type missing here resolves to the
 * `#888888` fallback below, which is a bug rather than a default.
 */
export const NODE_TYPE_VARS: Record<string, string> = {
  Process: "--graph-process",
  Step: "--graph-step",
  Decision: "--graph-decision",
  DataElement: "--graph-data-element",
  Activity: "--graph-activity",
  Role: "--graph-role",
  System: "--graph-system",
  Evidence: "--graph-evidence",
}

/**
 * CSS custom property backing each automation-readiness class
 * (docs/process-model.md §6).
 *
 * Separate from `NODE_TYPE_VARS` because this is not a type: it is what the
 * readiness computation *concludes* about a `DataElement`, and the difference
 * between "a system holds this" and "a person holds this" is the entire
 * question when deciding what can be automated.
 */
export const ELEMENT_CLASS_VARS: Record<string, string> = {
  "system-backed": "--graph-system-backed",
  "human-only": "--graph-human-only",
  unsourced: "--graph-unsourced",
}

export type GraphPalette = {
  /** Node fill per `NodeType`, plus a fallback for unknown types. */
  node: Record<string, string>
  /** Node fill per readiness class, for a decision's data dependencies. */
  elementClass: Record<string, string>
  fallback: string
  edge: string
  dim: string
  highlight: string
  background: string
  foreground: string
  /** 3D-only: lights, fog and backdrop (task 0050). Tokens, not hex literals. */
  keyLight: string
  fillLight: string
  rimLight: string
  fog: string
  space: string
}

/**
 * Resolve any CSS colour -- `oklch()` included -- to `#rrggbb`.
 *
 * `getComputedStyle` hands back whatever notation was authored, and three.js
 * cannot parse `oklch()`. A 1x1 canvas can: the 2D context accepts every CSS
 * colour syntax the browser knows and gives back sRGB bytes, which is exactly
 * the conversion needed and the only one that stays correct as the palette
 * changes notation.
 */
function toHex(value: string, fallback: string): string {
  const trimmed = value.trim()
  if (!trimmed) return fallback
  const canvas = document.createElement("canvas")
  canvas.width = 1
  canvas.height = 1
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return fallback
  ctx.fillStyle = fallback
  ctx.fillStyle = trimmed
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
}

export function readPalette(): GraphPalette {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string) =>
    toHex(style.getPropertyValue(name), fallback)

  const node: Record<string, string> = {}
  for (const [type, variable] of Object.entries(NODE_TYPE_VARS)) {
    node[type] = read(variable, "#888888")
  }
  const elementClass: Record<string, string> = {}
  for (const [name, variable] of Object.entries(ELEMENT_CLASS_VARS)) {
    elementClass[name] = read(variable, "#888888")
  }
  return {
    node,
    elementClass,
    fallback: read("--muted-foreground", "#888888"),
    edge: read("--graph-edge", "#888888"),
    dim: read("--graph-dim", "#cccccc"),
    highlight: read("--graph-highlight", "#e08b2a"),
    background: read("--background", "#ffffff"),
    foreground: read("--foreground", "#000000"),
    keyLight: read("--graph-key-light", "#ffffff"),
    fillLight: read("--graph-fill-light", "#c8d0e0"),
    rimLight: read("--graph-rim-light", "#e08b2a"),
    fog: read("--graph-fog", "#ffffff"),
    space: read("--graph-space", "#f2f4f8"),
  }
}

/**
 * The palette for the active theme, re-read whenever the theme changes.
 *
 * Watches the `class` attribute on `<html>` rather than the theme-provider
 * value: that class is what actually swaps the custom properties, and it
 * covers the `system` theme following the OS without a second listener.
 */
export function useGraphPalette(): GraphPalette {
  const [palette, setPalette] = useState<GraphPalette>(() => readPalette())

  useEffect(() => {
    const reread = () => setPalette(readPalette())
    const observer = new MutationObserver(() => requestAnimationFrame(reread))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    })
    return () => observer.disconnect()
  }, [])

  return palette
}

/** The CSS custom property holding a node type's colour. */
export function nodeTypeVar(type: string): string {
  return NODE_TYPE_VARS[type] ?? "--muted-foreground"
}
