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

export type Bbox = {
  x: [number, number]
  y: [number, number]
  z: [number, number]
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

/**
 * Frame the whole graph.
 *
 * 2D reads a zoom off the bounding box against the viewport, as it always
 * has. 3D turns the box into a bounding sphere and solves for the distance at
 * which it fills the frustum -- the perspective equivalent, and the number the
 * published `zoom` is then relative to.
 */
export function fitCamera(
  mode: GraphMode,
  camera: Camera,
  rig: Rig,
  size: { width: number; height: number },
  bbox: Bbox,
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
    rig.zoom = clampZoom(
      Math.min(size.width / width, size.height / height) * 0.82,
    )
    applyZoom(mode, camera, rig)
    return
  }

  const depth = Math.max(bbox.z[1] - bbox.z[0], 1)
  const radius = Math.max(Math.hypot(width, height, depth) / 2, 1)
  const perspective = camera as PerspectiveCamera
  const halfFov = MathUtils.degToRad(perspective.fov) / 2
  // Fit vertically, then widen if the viewport is narrower than it is tall.
  const aspect = Math.max(perspective.aspect, 0.1)
  const effective = Math.min(halfFov, Math.atan(Math.tan(halfFov) * aspect))
  rig.target.copy(center)
  rig.fitDistance = (radius / Math.sin(effective)) * 1.08
  rig.zoom = 1
  camera.position
    .copy(center)
    .add(FIT_DIRECTION.clone().multiplyScalar(rig.fitDistance))
  camera.lookAt(center)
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
export function introPose(rig: Rig): { direction: Vector3; distance: number } {
  const direction = FIT_DIRECTION.clone()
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

export function fitDirection(): Vector3 {
  return FIT_DIRECTION.clone()
}
