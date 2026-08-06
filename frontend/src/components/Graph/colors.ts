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

/** CSS custom property backing each `NodeType` in app/ariadne/schema.py. */
export const NODE_TYPE_VARS: Record<string, string> = {
  Process: "--graph-process",
  ProcessStep: "--graph-process-step",
  Decision: "--graph-decision",
  Role: "--graph-role",
  System: "--graph-system",
  DataObject: "--graph-data-object",
  Exception: "--graph-exception",
  Policy: "--graph-policy",
  Evidence: "--graph-evidence",
}

export type GraphPalette = {
  /** Node fill per `NodeType`, plus a fallback for unknown types. */
  node: Record<string, string>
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
  return {
    node,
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
