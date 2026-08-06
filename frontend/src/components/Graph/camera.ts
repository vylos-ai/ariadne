import {
  type Camera,
  MathUtils,
  type OrthographicCamera,
  type PerspectiveCamera,
  Vector3,
} from "three"

/**
 * Camera maths for both graph modes (task 0050).
 *
 * We own the camera -- that is the whole point of stopping at
 * `r3f-forcegraph` rather than an all-in-one renderer (task 0043) -- so the
 * orthographic pan/zoom of the 2D view and the orbit/dolly of the 3D view are
 * both written here, behind one small set of mode-aware functions. The scene
 * component then has one interaction path instead of two, which is what keeps
 * 3D a *mode* rather than a fork.
 *
 * The unifying idea is `zoom`: in 2D it is `camera.zoom` literally; in 3D a
 * perspective camera has no such thing, so it is `fitDistance / distance` --
 * 1 at the fitted view, larger as you move in. Same number, same direction,
 * same clamps, so every caller (and every spec) works in both modes.
 */

export type GraphMode = "2d" | "3d"

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 40

/** Vertical field of view of the 3D camera, in degrees. */
export const FOV = 50

/**
 * The direction the 3D camera is fitted from: a three-quarter view.
 * Straight-on would render as a flat disc and give away nothing that 2D does
 * not already say better.
 */
const FIT_DIRECTION = new Vector3(0.62, 0.42, 1).normalize()

/**
 * The direction the 3D camera is fitted from in **flow** mode (task 0054).
 *
 * Much closer to head-on, and that is the point. A flow layout is a long thin
 * ribbon -- on the gold graph, 595 world units along the layer axis against
 * about 90 across -- and the three-quarter view above foreshortens precisely
 * the axis that carries all of the information, squeezing the sequence into a
 * short diagonal band. Measured on the gold graph, this angle recovers about a
 * tenth of the frame (coverage fill 0.58 to 0.67) and a couple of labels.
 *
 * Not exactly head-on, because a flow layout in 3D still has a third dimension
 * and a dead-on camera would render it as a flat diagram with no reason to be
 * in 3D at all. This keeps enough angle to read depth and gives the sequence
 * the long axis of the frame.
 *
 * **It is not enough, and this is where 3D flow stands.** Even from here only
 * about half the labels survive the declutter pass, against all 22 in 2D flow:
 * 22 nodes projected along a 600-unit ribbon land close enough together that
 * 20-pixel labels collide however the layout is tuned. That is a property of
 * combining a layered layout with a perspective camera, not a number left
 * untuned, and fixing it needs a design decision rather than a constant.
 */
const FLOW_FIT_DIRECTION = new Vector3(0.16, 0.22, 1).normalize()

/**
 * Breathing room left around the fitted graph in 3D (task 0052).
 *
 * Small on purpose: the fit below already reserves the space the labels need,
 * so this is not a guess at how much text overhangs a node. It is only there
 * so the outermost node does not sit exactly on the frame edge.
 */
const FIT_MARGIN = 1.04

export type Bbox = {
  x: [number, number]
  y: [number, number]
  z: [number, number]
}

/**
 * A point the fit has to keep on screen, and the room its label needs.
 *
 * `marginX`/`marginY` are fractions of the frame's half-width/half-height,
 * because that is the natural unit for a label drawn at a constant screen size
 * (task 0053): it occupies the same fraction of the frame wherever it is.
 * They are per-point rather than global so that only the nodes actually on the
 * silhouette pay for their own label, instead of every node paying for the
 * longest one in the graph.
 */
export type FitPoint = {
  position: Vector3
  marginX?: number
  marginY?: number
}

/**
 * The clip-space height a screen-space sprite needs to draw `px` pixels tall.
 *
 * Three's sprite shader multiplies the scale by the view depth when size
 * attenuation is off, which cancels the perspective divide exactly -- so a
 * sprite of scale `s` covers `s / tan(fov/2)` of NDC height whatever its
 * distance. This is the inverse of that, and `labelHeightPx` reads it back.
 */
export function screenLabelScale(
  camera: Camera,
  size: { width: number; height: number },
  px: number,
): number {
  const fov = (camera as PerspectiveCamera).fov ?? FOV
  return (
    (px * 2 * Math.tan(MathUtils.degToRad(fov) / 2)) / Math.max(size.height, 1)
  )
}

/** The drawn height, in pixels, of a label sprite of scale `scaleY`. */
export function labelHeightPx(
  mode: GraphMode,
  camera: Camera,
  size: { width: number; height: number },
  scaleY: number,
): number {
  // 2D labels are world-space sprites under an orthographic camera, so their
  // drawn height is simply the zoom -- unchanged, and correct there already.
  if (mode === "2d") return scaleY * (camera as OrthographicCamera).zoom
  const fov = (camera as PerspectiveCamera).fov ?? FOV
  return (scaleY * size.height) / (2 * Math.tan(MathUtils.degToRad(fov) / 2))
}

/**
 * Mutable camera state that is not on the camera itself: what it orbits
 * around, and the distance the published `zoom` is measured against.
 */
export type Rig = {
  target: Vector3
  fitDistance: number
  zoom: number
}

export function makeRig(): Rig {
  return { target: new Vector3(), fitDistance: 600, zoom: 1 }
}

function clampZoom(zoom: number): number {
  return Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM)
}

/** The camera's forward axis, in world space. */
export function forwardOf(camera: Camera, out = new Vector3()): Vector3 {
  return camera.getWorldDirection(out)
}

/**
 * How far `point` sits along the camera's view axis.
 *
 * This is the quantity a 3D node drag must leave alone: it is the "depth" of
 * the screen-parallel plane the node moves in.
 */
export function depthOf(camera: Camera, point: Vector3): number {
  const forward = forwardOf(camera)
  return point.clone().sub(camera.position).dot(forward)
}

/**
 * World units per screen pixel, at `depth` along the view axis.
 *
 * Orthographic: constant, `1 / zoom` -- which is exactly the divisor the 2D
 * view has always used. Perspective: proportional to depth, which is why the
 * 3D drag has to be told which plane it is happening in.
 */
export function worldPerPixel(
  mode: GraphMode,
  camera: Camera,
  size: { width: number; height: number },
  depth: number,
): number {
  if (mode === "2d") return 1 / (camera as OrthographicCamera).zoom
  const perspective = camera as PerspectiveCamera
  const halfFov = MathUtils.degToRad(perspective.fov) / 2
  return (2 * Math.max(depth, 1) * Math.tan(halfFov)) / size.height
}

/** The camera's right and up axes, in world space. */
export function screenAxes(camera: Camera) {
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
  const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
  return { right, up }
}

/**
 * The world-space displacement of a node dragged by (`dx`, `dy`) pixels.
 *
 * **The stated rule for 3D**: a node moves in the plane parallel to the
 * screen that passes through its own current position. That is the only plane
 * in which pointer motion maps one-to-one onto what the user sees, so the node
 * lands under the cursor and its depth from the camera is unchanged. The
 * alternatives were considered and rejected: the world XY plane makes the drag
 * behave differently at every orbit angle, and a depth-changing drag has no
 * pointer axis to bind to.
 */
export function dragDelta(
  mode: GraphMode,
  camera: Camera,
  size: { width: number; height: number },
  point: Vector3,
  dx: number,
  dy: number,
): Vector3 {
  const scale = worldPerPixel(mode, camera, size, depthOf(camera, point))
  if (mode === "2d") return new Vector3(dx * scale, -dy * scale, 0)
  const { right, up } = screenAxes(camera)
  return right.multiplyScalar(dx * scale).add(up.multiplyScalar(-dy * scale))
}

/** Push the rig's `zoom` onto the camera. */
export function applyZoom(mode: GraphMode, camera: Camera, rig: Rig) {
  if (mode === "2d") {
    const ortho = camera as OrthographicCamera
    ortho.zoom = rig.zoom
    ortho.updateProjectionMatrix()
    return
  }
  const direction = camera.position.clone().sub(rig.target)
  if (direction.lengthSq() === 0) direction.copy(FIT_DIRECTION)
  direction.normalize().multiplyScalar(rig.fitDistance / rig.zoom)
  camera.position.copy(rig.target).add(direction)
  camera.lookAt(rig.target)
  camera.updateMatrixWorld()
}

export function zoomBy(mode: GraphMode, camera: Camera, rig: Rig, by: number) {
  rig.zoom = clampZoom(rig.zoom * by)
  applyZoom(mode, camera, rig)
}

/**
 * Orbit the 3D camera around its target. Azimuth is unbounded; polar angle
 * stops just short of the poles, where the up vector flips and the scene
 * appears to snap.
 */
export function orbitCamera(camera: Camera, rig: Rig, dx: number, dy: number) {
  const offset = camera.position.clone().sub(rig.target)
  const radius = offset.length()
  let theta = Math.atan2(offset.x, offset.z)
  let phi = Math.acos(Math.min(1, Math.max(-1, offset.y / radius)))
  theta -= dx * 0.005
  phi = Math.min(Math.PI - 0.08, Math.max(0.08, phi - dy * 0.005))
  camera.position.set(
    rig.target.x + radius * Math.sin(phi) * Math.sin(theta),
    rig.target.y + radius * Math.cos(phi),
    rig.target.z + radius * Math.sin(phi) * Math.cos(theta),
  )
  camera.lookAt(rig.target)
  camera.updateMatrixWorld()
}

/**
 * Pan: in 2D the camera slides in its own plane; in 3D camera *and* target
 * move together, so the orbit pivot stays where the picture is.
 */
export function panCamera(
  mode: GraphMode,
  camera: Camera,
  rig: Rig,
  size: { width: number; height: number },
  dx: number,
  dy: number,
) {
  if (mode === "2d") {
    const scale = worldPerPixel(mode, camera, size, 0)
    camera.position.x -= dx * scale
    camera.position.y += dy * scale
    return
  }
  const distance = camera.position.distanceTo(rig.target)
  const scale = worldPerPixel(mode, camera, size, distance)
  const { right, up } = screenAxes(camera)
  const shift = right
    .multiplyScalar(-dx * scale)
    .add(up.multiplyScalar(dy * scale))
  camera.position.add(shift)
  rig.target.add(shift)
  camera.updateMatrixWorld()
}

/** The axis-aligned box a set of points spans. */
function pointsBbox(points: Vector3[]): Bbox {
  const min = new Vector3(Infinity, Infinity, Infinity)
  const max = new Vector3(-Infinity, -Infinity, -Infinity)
  for (const point of points) {
    min.min(point)
    max.max(point)
  }
  return { x: [min.x, max.x], y: [min.y, max.y], z: [min.z, max.z] }
}

/**
 * Frame the whole graph.
 *
 * 2D reads a zoom off the drawn bounding box against the viewport, as it
 * always has. 3D solves for the distance at which every node -- plus the room
 * its label needs -- lands inside the frustum.
 *
 * **Why 3D works from the nodes and 2D from the box** (task 0052; 3D used to
 * fit a bounding *sphere* around the box and filled about a third of the
 * canvas). Under an orthographic camera aligned with the box, the box's
 * extremes and the point cloud's extremes are the same thing, so there is
 * nothing to gain. Under a perspective camera looking along a diagonal they
 * are not: the silhouette of the box is set by corners that no node is
 * anywhere near, and every one of those empty corners is paid for as margin.
 * Fitting the nodes themselves is both tighter and exact.
 *
 * `bbox` still comes from `getGraphBbox()`, which measures every drawn
 * geometry; the difference between it and the box the node positions span is
 * the room the node spheres overrun their centres by, and that is carried into
 * the 3D fit as padding rather than thrown away.
 *
 * **Labels are no longer in that number** (task 0053). A screen-space sprite's
 * geometry is a unit quad scaled in clip space, so `getGraphBbox()` sees
 * essentially nothing of it and would happily frame the graph with the text
 * hanging off the edge. Their room is reserved instead by `FitPoint`'s
 * fractional margins, which shrink the effective frustum rather than padding
 * the world -- the right shape for something whose size does not depend on
 * where the camera ends up.
 */
export function fitCamera(
  mode: GraphMode,
  camera: Camera,
  rig: Rig,
  size: { width: number; height: number },
  bbox: Bbox,
  points: FitPoint[],
  direction: Vector3 = FIT_DIRECTION,
) {
  const center = new Vector3(
    (bbox.x[0] + bbox.x[1]) / 2,
    (bbox.y[0] + bbox.y[1]) / 2,
    mode === "2d" ? 0 : (bbox.z[0] + bbox.z[1]) / 2,
  )
  const width = Math.max(bbox.x[1] - bbox.x[0], 1)
  const height = Math.max(bbox.y[1] - bbox.y[0], 1)

  if (mode === "2d") {
    rig.target.set(center.x, center.y, 0)
    camera.position.set(center.x, center.y, camera.position.z)
    // `bbox` is the *drawn* box: it already contains the node spheres and, in
    // 2D, the world-space label sprites. So this factor is breathing room and
    // nothing else, and at 0.82 it was reserving room for the labels a second
    // time -- about a fifth of the canvas left empty, visible as a coverage
    // fill well below the 3D view's on the same graph.
    //
    // Not pushed all the way to a hairline. 3D cannot match it: its labels are
    // a fixed pixel size, so the room they need is reserved as a fraction of
    // the *frame* rather than as world-space padding that the fit then shrinks
    // along with everything else. Taking 2D to 0.96 opened a gap wide enough
    // to trip the spec that holds the two modes' framing comparable, and that
    // spec is worth more than the last six percent.
    rig.zoom = clampZoom(
      Math.min(size.width / width, size.height / height) * 0.9,
    )
    applyZoom(mode, camera, rig)
    return
  }

  const perspective = camera as PerspectiveCamera
  const halfFov = MathUtils.degToRad(perspective.fov) / 2
  // The aspect of the canvas we are fitting to, not whatever the camera was
  // last configured with -- on a resize this runs before r3f updates it.
  const aspect = Math.max(size.width / Math.max(size.height, 1), 0.1)
  const tanY = Math.tan(halfFov)
  const tanX = tanY * aspect

  // The camera basis for a `lookAt` from `target + direction * distance`:
  // three's local +Z points back towards the camera.
  const zAxis = direction.clone()
  const xAxis = new Vector3().crossVectors(new Vector3(0, 1, 0), zAxis)
  if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0)
  xAxis.normalize()
  const yAxis = new Vector3().crossVectors(zAxis, xAxis).normalize()

  // Fall back to the box's own corners when there are no points to fit.
  const fitted: FitPoint[] =
    points.length > 0
      ? points
      : ([] as FitPoint[]).concat(
          ...bbox.x.map((cx) =>
            bbox.y.flatMap((cy) =>
              bbox.z.map((cz) => ({ position: new Vector3(cx, cy, cz) })),
            ),
          ),
        )

  // How far the drawing overruns the node centres, per axis.
  const nodes = pointsBbox(fitted.map((point) => point.position))
  const padX = Math.max((width - (nodes.x[1] - nodes.x[0])) / 2, 0)
  const padY = Math.max((height - (nodes.y[1] - nodes.y[0])) / 2, 0)

  const target = new Vector3(
    (nodes.x[0] + nodes.x[1]) / 2,
    (nodes.y[0] + nodes.y[1]) / 2,
    (nodes.z[0] + nodes.z[1]) / 2,
  )

  let distance = 0
  const relative = new Vector3()
  for (const point of fitted) {
    relative.copy(point.position).sub(target)
    // Along the view axis, positive towards the camera.
    const towards = relative.dot(zAxis)
    // A label covering a fixed fraction of the frame is the same as a frustum
    // that much narrower, at every distance -- so it divides the tangent
    // rather than adding to the offset. Capped so a pathological label cannot
    // push the solve to infinity.
    const marginX = Math.min(point.marginX ?? 0, 0.35)
    const marginY = Math.min(point.marginY ?? 0, 0.35)
    distance = Math.max(
      distance,
      towards + (Math.abs(relative.dot(xAxis)) + padX) / (tanX * (1 - marginX)),
      towards + (Math.abs(relative.dot(yAxis)) + padY) / (tanY * (1 - marginY)),
    )
  }

  // A floor at the graph's own radius. On a very wide canvas the solve above
  // is free to come in close enough that perspective starts to distort the
  // shape it is meant to be showing; this stops short of that.
  const radius =
    Math.hypot(
      nodes.x[1] - nodes.x[0],
      nodes.y[1] - nodes.y[0],
      nodes.z[1] - nodes.z[0],
    ) / 2

  rig.target.copy(target)
  rig.fitDistance = Math.max(distance * FIT_MARGIN, radius * 1.2, 1)
  rig.zoom = 1
  camera.position
    .copy(target)
    .add(direction.clone().multiplyScalar(rig.fitDistance))
  camera.lookAt(target)
  camera.updateMatrixWorld()
  perspective.near = Math.max(rig.fitDistance / 200, 0.5)
  perspective.far = rig.fitDistance * 12
  perspective.updateProjectionMatrix()
}

/**
 * The pose the opening camera move starts from: further out and swung round,
 * so the graph resolves into its shape rather than appearing fully formed.
 * Purely presentational, and skipped entirely under `prefers-reduced-motion`.
 */
export function introPose(
  rig: Rig,
  from: Vector3 = FIT_DIRECTION,
): { direction: Vector3; distance: number } {
  const direction = from.clone()
  const theta = Math.atan2(direction.x, direction.z) - 0.85
  const phi = Math.acos(direction.y) - 0.28
  return {
    direction: new Vector3(
      Math.sin(phi) * Math.sin(theta),
      Math.cos(phi),
      Math.sin(phi) * Math.cos(theta),
    ).normalize(),
    distance: rig.fitDistance * 2.1,
  }
}

/** The pose the fit uses, which flow mode deliberately changes. */
export function fitDirection(flow = false): Vector3 {
  return (flow ? FLOW_FIT_DIRECTION : FIT_DIRECTION).clone()
}
