import {
  CanvasTexture,
  LinearFilter,
  Sprite,
  SpriteMaterial,
  type Texture,
} from "three"

/**
 * Text labels as canvas-textured sprites.
 *
 * Deliberately not a React component per node: a label is a pooled three.js
 * object built once and reused, which is the whole reason this stack was
 * chosen. Textures are cached by (text, colour) so repeated labels and theme
 * flips do not allocate again.
 */

const TEXTURE_CACHE = new Map<string, { texture: Texture; aspect: number }>()
const FONT_PX = 64
const PADDING = 12

function labelTexture(text: string, color: string) {
  const key = `${color}::${text}`
  const cached = TEXTURE_CACHE.get(key)
  if (cached) return cached

  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("2D context unavailable for graph labels")

  const font = `500 ${FONT_PX}px Anuphan, system-ui, sans-serif`
  ctx.font = font
  const width = Math.ceil(ctx.measureText(text).width) + PADDING * 2
  const height = FONT_PX + PADDING * 2
  canvas.width = width
  canvas.height = height

  ctx.font = font
  ctx.fillStyle = color
  ctx.textBaseline = "middle"
  ctx.textAlign = "center"
  ctx.fillText(text, width / 2, height / 2)

  const texture = new CanvasTexture(canvas)
  texture.minFilter = LinearFilter
  const entry = { texture, aspect: width / height }
  TEXTURE_CACHE.set(key, entry)
  return entry
}

/** Truncate hard: a node label is a handle, the detail panel has the full text. */
export function shortLabel(label: string, max = 34): string {
  const clean = label.replace(/\s+/g, " ").trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function makeLabelSprite(
  text: string,
  color: string,
  height: number,
): Sprite {
  const { texture, aspect } = labelTexture(text, color)
  const sprite = new Sprite(
    new SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  )
  sprite.scale.set(height * aspect, height, 1)
  return sprite
}
