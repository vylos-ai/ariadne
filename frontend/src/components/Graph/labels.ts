import {
  CanvasTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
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
const ASPECT_CACHE = new Map<string, number>()
const FONT_PX = 64
const PADDING = 12
const FONT = `500 ${FONT_PX}px Anuphan, system-ui, sans-serif`
const TEXTURE_HEIGHT = FONT_PX + PADDING * 2

/** Halo stroke width, in texture pixels. */
const HALO_PX = FONT_PX * 0.16

/**
 * The transparent margin around a label's drawn ink, as a fraction of the
 * label's height.
 *
 * The texture is padded so the halo has somewhere to go, and that padding is
 * never drawn -- so treating the whole sprite as solid when deciding which
 * labels collide throws away real space and hides labels that would not have
 * touched. This is the honest inset: the padding, less the half-stroke the
 * halo actually occupies.
 */
export const LABEL_INK_INSET = (PADDING - HALO_PX / 2) / TEXTURE_HEIGHT

let metrics: CanvasRenderingContext2D | null = null

/**
 * How wide a label is, relative to its height.
 *
 * Exposed separately from the sprite because the camera fit needs to know how
 * much room a label will take *before* one is built (task 0053): a label drawn
 * at a constant screen size no longer shows up in `getGraphBbox()`, so the
 * space it needs has to be reserved from its measured width instead.
 */
export function labelAspect(text: string): number {
  const cached = ASPECT_CACHE.get(text)
  if (cached !== undefined) return cached
  if (!metrics) {
    const ctx = document.createElement("canvas").getContext("2d")
    if (!ctx) throw new Error("2D context unavailable for graph labels")
    metrics = ctx
  }
  metrics.font = FONT
  const width = Math.ceil(metrics.measureText(text).width) + PADDING * 2
  const aspect = width / TEXTURE_HEIGHT
  ASPECT_CACHE.set(text, aspect)
  return aspect
}

function labelTexture(text: string, color: string, halo?: string) {
  const key = `${color}::${halo ?? ""}::${text}`
  const cached = TEXTURE_CACHE.get(key)
  if (cached) return cached

  const aspect = labelAspect(text)
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("2D context unavailable for graph labels")

  const width = Math.round(aspect * TEXTURE_HEIGHT)
  canvas.width = width
  canvas.height = TEXTURE_HEIGHT

  ctx.font = FONT
  ctx.textBaseline = "middle"
  ctx.textAlign = "center"
  if (halo) {
    // The outline cartographic renderers use, and for the same reason: in 3D a
    // label crosses whatever geometry happens to lie behind it, and on a
    // mid-tone node surface dark-on-dark or light-on-light simply stops being
    // readable. Baking the halo into the texture costs one extra stroke at
    // build time and then works against any background, at any camera angle,
    // with no per-frame test and nothing to keep in sync.
    //
    // A backing plate was the alternative and was rejected: it is opaque, so
    // it would hide the edges and nodes a label passes over -- trading a
    // contrast problem for an occlusion one.
    //
    // Note this fixes *contrast*, not occlusion. A label behind a nearer
    // sphere is still drawn behind it, deliberately: depth-testing the labels
    // is what stops text from the back of the graph floating over the front,
    // which would be the more confusing failure.
    ctx.lineWidth = HALO_PX
    ctx.lineJoin = "round"
    ctx.miterLimit = 2
    ctx.strokeStyle = halo
    ctx.strokeText(text, width / 2, TEXTURE_HEIGHT / 2)
  }
  ctx.fillStyle = color
  ctx.fillText(text, width / 2, TEXTURE_HEIGHT / 2)

  const texture = new CanvasTexture(canvas)
  // Mipmapped minification, which the 3D view needs: a label drawn at a fixed
  // 20 CSS pixels is a ~4x reduction of this 64px glyph run, and a single
  // bilinear tap at that ratio drops most of the strokes and shimmers as the
  // camera turns. It is a filtering change, not a behaviour change -- 2D is
  // downscaling the same texture too, and only ever looked better for it.
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  const entry = { texture, aspect }
  TEXTURE_CACHE.set(key, entry)
  return entry
}

/** Truncate hard: a node label is a handle, the detail panel has the full text. */
export function shortLabel(label: string, max = 34): string {
  const clean = label.replace(/\s+/g, " ").trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/**
 * A billboarded text label.
 *
 * `screenSpace` turns off three's size attenuation, which is what makes a
 * label's drawn size independent of how far the node is from the camera
 * (task 0053). `height` then stops being a world measurement and becomes the
 * clip-space height the sprite shader uses directly -- see `screenLabelScale`
 * in `camera.ts` for the conversion from pixels. The sprite is also anchored
 * by its bottom edge in that mode, so it grows upwards out of the node rather
 * than straddling a point whose screen offset it no longer matches.
 *
 * `halo` outlines the glyphs in the given colour. Both are optional and both
 * default off, which is exactly the 2D view's existing behaviour.
 */
export function makeLabelSprite(
  text: string,
  color: string,
  height: number,
  options: { screenSpace?: boolean; halo?: string } = {},
): Sprite {
  const { screenSpace = false, halo } = options
  const { texture, aspect } = labelTexture(text, color, halo)
  const sprite = new Sprite(
    new SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      sizeAttenuation: !screenSpace,
    }),
  )
  sprite.scale.set(height * aspect, height, 1)
  if (screenSpace) sprite.center.set(0.5, 0)
  return sprite
}
