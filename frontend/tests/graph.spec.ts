import { expect, type Page, test } from "@playwright/test"

/**
 * Graph view (task 0044).
 *
 * The renderer is WebGL, so there is no DOM to assert the drawing against.
 * These specs therefore assert the *state that drives* the renderer, which the
 * view publishes on the canvas wrapper as `data-graph-state` (a JSON blob),
 * plus the ordinary DOM around it (legend, node list, detail panel).
 */

type GraphState = {
  nodes: number
  edges: number
  settled: boolean
  reducedMotion: boolean
  highlighted: number
  dimmedEdges: number
  pinned: string[]
  zoom: number
  mode: "2d" | "3d"
  layout: "force" | "flow"
  dagLoops: number
}

/**
 * Where every node settled, and how much room it draws (task 0054).
 *
 * `radius` is the renderer's own `cbrt(nodeVal) * nodeRelSize`, so "these two
 * nodes overlap" means the same thing to a spec as it does to the picture. As
 * everywhere else in this file, nothing here is a pixel coordinate: the
 * assertions below are all on *relations* between positions -- how many pairs
 * intersect, how far apart the process islands are, which way the flow runs.
 */
type NodePosition = {
  id: string
  type: string
  x: number
  y: number
  z: number
  radius: number
}

async function readPositions(page: Page): Promise<NodePosition[]> {
  const positions = await page.evaluate(() =>
    window.__ariadneGraph?.positions(),
  )
  if (!positions) throw new Error("the graph exposes no positions")
  return positions
}

function surfaceGaps(positions: NodePosition[]) {
  const gaps: { pair: string; gap: number }[] = []
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const a = positions[i]
      const b = positions[j]
      gaps.push({
        pair: `${a.id} / ${b.id}`,
        gap: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) - a.radius - b.radius,
      })
    }
  }
  return gaps
}

/** Every pair of nodes whose drawn spheres intersect. */
function overlappingPairs(positions: NodePosition[]): string[] {
  return surfaceGaps(positions)
    .filter((entry) => entry.gap < 0)
    .map((entry) => entry.pair)
}

/**
 * The tightest clearance between any two node surfaces, in world units.
 *
 * This, and not the overlap count, is the number that actually moved on the
 * gold graph: 22 nodes are sparse enough that stock d3-force happened not to
 * intersect any two spheres, while leaving them 2.4 units apart -- less than
 * one node radius, which is what "everything bunches" looks like as a
 * measurement. Asserting only "no overlaps" would therefore have passed
 * before the tuning and guards nothing.
 */
function minSurfaceGap(positions: NodePosition[]): number {
  return Math.min(...surfaceGaps(positions).map((entry) => entry.gap))
}

/**
 * How much of the canvas the drawn graph actually occupies (task 0052).
 *
 * `fill` is the larger of the graph's projected width/height as a fraction of
 * the frame, `inside` the fraction of nodes projected within it. Together they
 * say "the graph fills the canvas and nothing is off-screen" without asserting
 * a single pixel coordinate -- which is the only way to state the framing
 * contract for a WebGL view.
 */
async function readCoverage(page: Page) {
  const coverage = await page.evaluate(() => window.__ariadneGraph?.coverage())
  if (!coverage) throw new Error("the graph exposes no coverage")
  return coverage
}

/**
 * The label sprites the renderer currently holds (task 0053).
 *
 * `x`/`y` are the centre of the label's drawn ink in canvas pixels and
 * `widthPx`/`heightPx` its extent, so a spec can reason about size uniformity
 * and overlap without asserting a single pixel *coordinate* -- every assertion
 * below is on a relation between labels, not on where any one of them landed.
 */
type LabelInfo = {
  id: string
  visible: boolean
  x: number
  y: number
  widthPx: number
  heightPx: number
}

async function readLabels(page: Page): Promise<LabelInfo[]> {
  const labels = await page.evaluate(() => window.__ariadneGraph?.labels())
  if (!labels) throw new Error("the graph exposes no labels")
  return labels
}

function labelRect(label: LabelInfo) {
  return {
    left: label.x - label.widthPx / 2,
    right: label.x + label.widthPx / 2,
    top: label.y - label.heightPx / 2,
    bottom: label.y + label.heightPx / 2,
  }
}

function labelsOverlap(a: LabelInfo, b: LabelInfo): boolean {
  const one = labelRect(a)
  const two = labelRect(b)
  return (
    one.left < two.right &&
    two.left < one.right &&
    one.top < two.bottom &&
    two.top < one.bottom
  )
}

async function readState(page: Page): Promise<GraphState> {
  const raw = await page
    .getByTestId("graph-canvas")
    .getAttribute("data-graph-state")
  return JSON.parse(raw ?? "{}")
}

/**
 * The `<canvas>` box, not the wrapper's: `firstNode()` reports coordinates in
 * the renderer's own viewport, and the wrapper has a 1px border. That pixel is
 * enough to change which node a ray meets when one sits in front of another.
 */
async function canvasBox(page: Page) {
  const box = await page
    .getByTestId("graph-canvas")
    .locator("canvas")
    .boundingBox()
  if (!box) throw new Error("the graph canvas has no box")
  return box
}

async function waitForSettled(page: Page) {
  await expect
    .poll(async () => (await readState(page)).settled, { timeout: 30_000 })
    .toBe(true)
}

async function gotoGraph(page: Page) {
  await page.goto("/graph")
  await expect(page.getByTestId("graph-canvas")).toBeVisible({
    timeout: 15_000,
  })
  await waitForSettled(page)
}

test.describe("graph view", () => {
  test("is reachable from the sidebar and renders the graph", async ({
    page,
  }) => {
    await page.goto("/")
    await page.getByRole("link", { name: "Graph" }).click()
    await expect(page).toHaveURL(/\/graph$/)

    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 15_000,
    })
    await waitForSettled(page)

    const state = await readState(page)
    expect(state.nodes).toBeGreaterThan(0)
    expect(state.edges).toBeGreaterThan(0)

    // The legend reports what is on screen, per node type.
    await expect(page.getByTestId("graph-legend")).toBeVisible()
    await expect(page.getByTestId("legend-toggle-ProcessStep")).toBeVisible()
  })

  test("selecting a node highlights its neighbours and dims the rest", async ({
    page,
  }) => {
    await gotoGraph(page)
    expect((await readState(page)).highlighted).toBe(0)

    await page.getByTestId("node-list-item").first().click()

    const state = await readState(page)
    expect(state.highlighted).toBeGreaterThan(1)
    expect(state.dimmedEdges).toBeGreaterThan(0)
    await expect(page.getByTestId("node-list-item").first()).toHaveAttribute(
      "data-selected",
      "true",
    )
  })

  test("clicking a node in the canvas selects it", async ({ page }) => {
    await gotoGraph(page)

    const box = await canvasBox(page)
    const target = await page.evaluate(() => window.__ariadneGraph?.firstNode())
    expect(target).toBeTruthy()

    await page.mouse.click(box.x + target!.screenX, box.y + target!.screenY)

    await expect(page.getByTestId("node-detail")).toHaveAttribute(
      "data-node-id",
      target!.id,
    )
  })

  test("selecting a node surfaces its evidence", async ({ page }) => {
    await gotoGraph(page)

    await page
      .getByTestId("node-list-item")
      .filter({ hasText: "Inspect returned item" })
      .first()
      .click()

    const detail = page.getByTestId("node-detail")
    await expect(detail).toBeVisible()
    await expect(detail.getByTestId("evidence-item").first()).toBeVisible({
      timeout: 15_000,
    })
    // Provenance means the source text, not just an id.
    await expect(detail.getByTestId("evidence-item").first()).toContainText(
      /\w{20,}/,
    )
  })

  test("the process filter narrows the view", async ({ page }) => {
    await gotoGraph(page)

    // Evidence is hidden by default; show it so the narrowing is observable.
    await page.getByTestId("legend-toggle-Evidence").click()
    const withEvidence = (await readState(page)).nodes

    await page.getByTestId("process-filter").click()
    await page.getByRole("option").nth(1).click()
    await waitForSettled(page)

    const scoped = (await readState(page)).nodes
    expect(scoped).toBeGreaterThan(0)
    expect(scoped).toBeLessThan(withEvidence)
  })

  test("the process landscape shows one node per process", async ({ page }) => {
    await gotoGraph(page)

    await page.getByTestId("landscape-toggle").click()
    await waitForSettled(page)

    // The gold graph holds a single process, which must still appear: a
    // process that shares nothing is a finding, not a reason to drop it.
    expect((await readState(page)).nodes).toBe(1)

    await page.getByTestId("landscape-toggle").click()
    await waitForSettled(page)
    expect((await readState(page)).nodes).toBeGreaterThan(1)
  })

  test("honours prefers-reduced-motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await gotoGraph(page)

    const state = await readState(page)
    expect(state.reducedMotion).toBe(true)
    // No animated settling: the layout is already final when it first paints.
    expect(state.settled).toBe(true)
  })

  test("pan/zoom survives toggling the legend", async ({ page }) => {
    await gotoGraph(page)

    const box = await canvasBox(page)
    const before = (await readState(page)).zoom

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -400)
    await expect
      .poll(async () => (await readState(page)).zoom)
      .toBeGreaterThan(before)

    const zoomed = (await readState(page)).zoom
    await page.getByTestId("legend-toggle").click()
    await page.getByTestId("legend-toggle").click()

    expect((await readState(page)).zoom).toBeCloseTo(zoomed, 5)
  })

  test("dragging a node pins it as a layout constraint", async ({ page }) => {
    await gotoGraph(page)

    const box = await canvasBox(page)
    const target = await page.evaluate(() => window.__ariadneGraph?.firstNode())
    expect(target).toBeTruthy()

    const before = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )

    await page.mouse.move(box.x + target!.screenX, box.y + target!.screenY)
    await page.mouse.down()
    await page.mouse.move(
      box.x + target!.screenX + 90,
      box.y + target!.screenY + 60,
      { steps: 8 },
    )
    await page.mouse.up()
    await waitForSettled(page)

    // Pinned, and the pin is a *constraint*: the layout keeps it where it was
    // dropped instead of the simulation dragging it back.
    expect((await readState(page)).pinned).toContain(target!.id)
    const after = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    expect(after).not.toEqual(before)
    const settledAgain = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    expect(settledAgain!.x).toBeCloseTo(after!.x, 3)
    expect(settledAgain!.y).toBeCloseTo(after!.y, 3)
  })

  test("copes with a graph big enough to matter", async ({ page }) => {
    await page.route("**/api/v1/graph", (route) => {
      const size = 2000
      const nodes = Array.from({ length: size }, (_, index) => ({
        id: `n${index}`,
        type: index % 7 === 0 ? "Process" : "ProcessStep",
        label: `Node ${index}`,
        properties: {},
        evidence_ids: [],
        is_evidence: false,
      }))
      const edges = Array.from({ length: size - 1 }, (_, index) => ({
        type: "triggers",
        source: `n${index}`,
        target: `n${index + 1}`,
        evidence_ids: ["e1"],
      }))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ nodes, edges, counts: {} }),
      })
    })

    await page.goto("/graph")
    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 20_000,
    })
    // It must still settle and stop, rather than pinning the GPU forever.
    await waitForSettled(page)
    expect((await readState(page)).nodes).toBe(2000)
  })

  test("makes no off-host network requests", async ({ page }) => {
    const offHost: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
        offHost.push(request.url())
      }
    })

    await gotoGraph(page)
    expect(offHost).toEqual([])
  })

  test("reports an unreachable API instead of a blank canvas", async ({
    page,
  }) => {
    await page.route("**/api/v1/graph", (route) => route.abort())
    await page.goto("/graph")

    await expect(page.getByTestId("graph-error")).toBeVisible({
      timeout: 15_000,
    })
  })

  test("reports an empty graph instead of a blank canvas", async ({ page }) => {
    await page.route("**/api/v1/graph", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ nodes: [], edges: [], counts: {} }),
      }),
    )
    await page.goto("/graph")

    await expect(page.getByTestId("graph-empty")).toBeVisible({
      timeout: 15_000,
    })
  })
})

/**
 * 3D mode (task 0050).
 *
 * 3D is a *mode* of the same view, so the behaviours 0044 established are
 * re-asserted here rather than assumed. As in 2D, nothing asserts pixel
 * coordinates -- what is asserted is settling, stability, and the stated rule
 * for which plane a dragged node moves in.
 */
test.describe("graph view: 3D mode", () => {
  // Every mode switch re-runs the simulation, and a run takes up to the 6s
  // cooldown plus the opening camera move. A spec that switches modes twice
  // and reloads therefore needs more than Playwright's default 30s -- which
  // is a fact about the settling contract, not slowness to paper over.
  test.describe.configure({ timeout: 120_000 })

  async function goto3d(page: Page) {
    await gotoGraph(page)
    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForSettled(page)
  }

  test("2D is the default; the toggle switches to 3D and persists", async ({
    page,
  }) => {
    await gotoGraph(page)
    expect((await readState(page)).mode).toBe("2d")

    await page.getByTestId("mode-toggle").click()
    await waitForSettled(page)
    expect((await readState(page)).mode).toBe("3d")

    await page.reload()
    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 15_000,
    })
    await waitForSettled(page)
    expect((await readState(page)).mode).toBe("3d")

    // ...and back, so the choice is genuinely the user's either way.
    await page.getByTestId("mode-toggle").click()
    await waitForSettled(page)
    expect((await readState(page)).mode).toBe("2d")
  })

  test("switching mode keeps the current selection", async ({ page }) => {
    await gotoGraph(page)
    await page.getByTestId("node-list-item").first().click()
    const detail = page.getByTestId("node-detail")
    // The panel renders a skeleton first, and that has no id on it yet.
    await expect(detail).toHaveAttribute("data-node-id", /.+/)
    const selected = await detail.getAttribute("data-node-id")

    await page.getByTestId("mode-toggle").click()
    await waitForSettled(page)

    expect((await readState(page)).mode).toBe("3d")
    await expect(detail).toHaveAttribute("data-node-id", selected!)
    expect((await readState(page)).highlighted).toBeGreaterThan(1)
  })

  test("the 3D layout settles and the animation stops", async ({ page }) => {
    await goto3d(page)
    expect((await readState(page)).settled).toBe(true)

    // Settled means the picture has stopped changing, intro camera move
    // included: positions must be the same a moment later.
    const target = await page.evaluate(() => window.__ariadneGraph?.firstNode())
    expect(target).toBeTruthy()
    const before = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    await page.waitForTimeout(1500)
    const after = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    expect(after!.x).toBeCloseTo(before!.x, 3)
    expect(after!.y).toBeCloseTo(before!.y, 3)
    expect(after!.z).toBeCloseTo(before!.z, 3)
    expect((await readState(page)).settled).toBe(true)
  })

  test("the 3D layout is genuinely three-dimensional", async ({ page }) => {
    await goto3d(page)
    const spread = await page.evaluate(() =>
      window.__ariadneGraph?.depthSpread(),
    )
    expect(spread!).toBeGreaterThan(0)
  })

  test("honours prefers-reduced-motion in 3D", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await goto3d(page)

    const state = await readState(page)
    expect(state.reducedMotion).toBe(true)
    // No animated settling and no intro camera move: final on first paint.
    expect(state.settled).toBe(true)
  })

  test("selecting a node highlights its neighbours in 3D", async ({ page }) => {
    await goto3d(page)
    expect((await readState(page)).highlighted).toBe(0)

    await page.getByTestId("node-list-item").first().click()

    const state = await readState(page)
    expect(state.highlighted).toBeGreaterThan(1)
    expect(state.dimmedEdges).toBeGreaterThan(0)
  })

  test("clicking a node in the 3D canvas selects it", async ({ page }) => {
    await goto3d(page)

    const box = await canvasBox(page)
    const target = await page.evaluate(() => window.__ariadneGraph?.firstNode())
    expect(target).toBeTruthy()

    await page.mouse.click(box.x + target!.screenX, box.y + target!.screenY)

    await expect(page.getByTestId("node-detail")).toHaveAttribute(
      "data-node-id",
      target!.id,
    )
  })

  test("zoom in 3D survives toggling the legend", async ({ page }) => {
    await goto3d(page)

    const box = await canvasBox(page)
    const before = (await readState(page)).zoom

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -400)
    await expect
      .poll(async () => (await readState(page)).zoom)
      .toBeGreaterThan(before)

    const zoomed = (await readState(page)).zoom
    await page.getByTestId("legend-toggle").click()
    await page.getByTestId("legend-toggle").click()
    expect((await readState(page)).zoom).toBeCloseTo(zoomed, 5)
  })

  /**
   * The stated rule: a node dragged in 3D moves in the plane that is parallel
   * to the screen and passes through its own current position. That plane is
   * the only one where pointer motion maps 1:1 to what the user sees, so the
   * node lands under the cursor -- and its depth from the camera is left
   * alone, which is what this asserts.
   */
  test("dragging a node in 3D moves it in the screen-parallel plane and pins it", async ({
    page,
  }) => {
    await goto3d(page)

    const box = await canvasBox(page)
    const target = await page.evaluate(() => window.__ariadneGraph?.firstNode())
    expect(target).toBeTruthy()

    const before = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    const depthBefore = await page.evaluate(
      (id: string) => window.__ariadneGraph?.cameraDepth(id),
      target!.id,
    )

    await page.mouse.move(box.x + target!.screenX, box.y + target!.screenY)
    await page.mouse.down()
    await page.mouse.move(
      box.x + target!.screenX + 90,
      box.y + target!.screenY + 60,
      { steps: 8 },
    )
    await page.mouse.up()
    await waitForSettled(page)

    expect((await readState(page)).pinned).toContain(target!.id)

    const after = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    expect(after).not.toEqual(before)

    // Depth from the camera is preserved: the drag stayed in the plane.
    const depthAfter = await page.evaluate(
      (id: string) => window.__ariadneGraph?.cameraDepth(id),
      target!.id,
    )
    expect(depthAfter!).toBeCloseTo(depthBefore!, 1)

    // And the pin is a layout *constraint*: the simulation leaves it there.
    const settledAgain = await page.evaluate(
      (id: string) => window.__ariadneGraph?.nodePosition(id),
      target!.id,
    )
    expect(settledAgain!.x).toBeCloseTo(after!.x, 3)
    expect(settledAgain!.y).toBeCloseTo(after!.y, 3)
    expect(settledAgain!.z).toBeCloseTo(after!.z, 3)
  })

  test("copes with a dense graph in 3D", async ({ page }) => {
    // 3D only earns its place on graphs too tangled to read flat, so the
    // size that matters is well past `LABEL_LIMIT`. It must still settle.
    await page.route("**/api/v1/graph", (route) => {
      const size = 1200
      const nodes = Array.from({ length: size }, (_, index) => ({
        id: `n${index}`,
        type: index % 9 === 0 ? "Process" : "ProcessStep",
        label: `Node ${index}`,
        properties: {},
        evidence_ids: [],
        is_evidence: false,
      }))
      const edges = Array.from({ length: size * 2 - 2 }, (_, index) => ({
        type: "triggers",
        source: `n${index % (size - 1)}`,
        target: `n${(index * 7 + 1) % size}`,
        evidence_ids: ["e1"],
      }))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ nodes, edges, counts: {} }),
      })
    })

    await goto3d(page)
    const state = await readState(page)
    expect(state.nodes).toBe(1200)
    expect(state.settled).toBe(true)
    // Past `LABEL_LIMIT` there are no labels at all, so the declutter pass of
    // task 0053 has nothing to do: the per-frame cost it adds is zero at
    // exactly the density where settling is hardest to keep.
    expect(await readLabels(page)).toEqual([])
  })

  test("makes no off-host network requests in 3D", async ({ page }) => {
    const offHost: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
        offHost.push(request.url())
      }
    })

    await goto3d(page)
    expect(offHost).toEqual([])
  })
})

/**
 * Maximise, collapsible panels, and the framing that follows from them
 * (task 0052).
 *
 * The canvas is the product, so these specs are about how many pixels it gets
 * and what the camera does with them. As everywhere else in this file, nothing
 * asserts a pixel *coordinate*: the assertions are on layout state
 * (`data-maximised`, `data-collapsed`), on canvas *size*, and on the coverage
 * numbers above.
 */
test.describe("graph view: maximise and panels", () => {
  test.describe.configure({ timeout: 120_000 })

  /** The rendered canvas, which is what maximising and collapsing grow. */
  async function canvasSize(page: Page) {
    const box = await canvasBox(page)
    return { width: box.width, height: box.height }
  }

  test("maximising fills the window and restores again, and persists", async ({
    page,
  }) => {
    await gotoGraph(page)
    const before = await canvasSize(page)
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "false",
    )

    await page.getByTestId("maximise-toggle").click()
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "true",
    )

    // Vertical space is reclaimed: the page heading is gone in this mode.
    await expect(
      page.getByRole("heading", { name: "Process graph" }),
    ).toBeHidden()

    await expect
      .poll(async () => (await canvasSize(page)).height)
      .toBeGreaterThan(before.height)

    // The choice survives a reload, like the 2D/3D mode does.
    await page.reload()
    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "true",
    )
    await waitForSettled(page)

    await page.getByTestId("maximise-toggle").click()
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "false",
    )
    await expect
      .poll(async () => (await canvasSize(page)).height)
      .toBeLessThan(before.height + 1)
  })

  test("Escape leaves maximised mode", async ({ page }) => {
    await gotoGraph(page)
    await page.getByTestId("maximise-toggle").click()
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "true",
    )

    await page.keyboard.press("Escape")
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "false",
    )
  })

  test("each side panel collapses and expands independently", async ({
    page,
  }) => {
    await gotoGraph(page)
    const full = await canvasSize(page)

    const left = page.getByTestId("graph-panel-left")
    const right = page.getByTestId("graph-panel-right")
    await expect(left).toHaveAttribute("data-collapsed", "false")
    await expect(right).toHaveAttribute("data-collapsed", "false")

    await page.getByTestId("left-panel-toggle").click()
    await expect(left).toHaveAttribute("data-collapsed", "true")
    await expect(right).toHaveAttribute("data-collapsed", "false")
    // The list itself is gone, but the way back is not.
    await expect(page.getByTestId("node-search")).toBeHidden()
    await expect(page.getByTestId("left-panel-toggle")).toBeVisible()
    await expect
      .poll(async () => (await canvasSize(page)).width)
      .toBeGreaterThan(full.width)

    const oneCollapsed = await canvasSize(page)
    await page.getByTestId("right-panel-toggle").click()
    await expect(right).toHaveAttribute("data-collapsed", "true")
    // Evidence is the trust boundary: collapsing it must stay reversible.
    await expect(page.getByTestId("right-panel-toggle")).toBeVisible()
    await expect
      .poll(async () => (await canvasSize(page)).width)
      .toBeGreaterThan(oneCollapsed.width)

    await page.getByTestId("left-panel-toggle").click()
    await expect(left).toHaveAttribute("data-collapsed", "false")
    await expect(page.getByTestId("node-search")).toBeVisible()
    await page.getByTestId("right-panel-toggle").click()
    await expect(right).toHaveAttribute("data-collapsed", "false")
    await expect
      .poll(async () => (await canvasSize(page)).width)
      .toBeLessThan(full.width + 1)
  })

  test("the collapsed panels persist across a reload", async ({ page }) => {
    await gotoGraph(page)
    await page.getByTestId("left-panel-toggle").click()
    await page.getByTestId("right-panel-toggle").click()

    await page.reload()
    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByTestId("graph-panel-left")).toHaveAttribute(
      "data-collapsed",
      "true",
    )
    await expect(page.getByTestId("graph-panel-right")).toHaveAttribute(
      "data-collapsed",
      "true",
    )
  })

  test("collapsing a panel refits the camera in 2D", async ({ page }) => {
    await gotoGraph(page)
    const before = await canvasSize(page)

    await page.getByTestId("left-panel-toggle").click()
    await page.getByTestId("right-panel-toggle").click()
    await page.getByTestId("maximise-toggle").click()
    await expect
      .poll(async () => (await canvasSize(page)).width)
      .toBeGreaterThan(before.width)

    // The graph is reframed for the canvas it now has: nothing off-screen,
    // and it still fills the frame rather than shrinking into a corner.
    await expect
      .poll(async () => (await readCoverage(page)).inside)
      .toBeCloseTo(1, 5)
    expect((await readCoverage(page)).fill).toBeGreaterThan(0.5)
  })

  test("collapsing a panel refits the camera in 3D", async ({ page }) => {
    await gotoGraph(page)
    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForSettled(page)
    const before = await canvasSize(page)

    await page.getByTestId("left-panel-toggle").click()
    await page.getByTestId("right-panel-toggle").click()
    await page.getByTestId("maximise-toggle").click()
    await expect
      .poll(async () => (await canvasSize(page)).width)
      .toBeGreaterThan(before.width)

    await expect
      .poll(async () => (await readCoverage(page)).inside)
      .toBeCloseTo(1, 5)
    expect((await readCoverage(page)).fill).toBeGreaterThan(0.5)
  })

  /**
   * The complaint that put this in the task: in 3D the graph sat in the middle
   * third of the canvas while 2D fitted well. Framing quality is the thing to
   * assert, and it is the same quantity in both modes.
   */
  test("the 3D view fills the canvas comparably to 2D", async ({ page }) => {
    await gotoGraph(page)
    const flat = await readCoverage(page)
    expect(flat.inside).toBeCloseTo(1, 5)
    expect(flat.fill).toBeGreaterThan(0.5)

    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForSettled(page)

    const solid = await readCoverage(page)
    expect(solid.inside).toBeCloseTo(1, 5)
    expect(solid.fill).toBeGreaterThan(flat.fill * 0.7)
  })

  test("selection, legend state and mode survive maximising", async ({
    page,
  }) => {
    await gotoGraph(page)

    // A legend change, a 3D switch and a selection.
    await page.getByTestId("legend-toggle-Evidence").click()
    await waitForSettled(page)
    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForSettled(page)
    await page.getByTestId("node-list-item").first().click()
    const detail = page.getByTestId("node-detail")
    await expect(detail).toHaveAttribute("data-node-id", /.+/)
    const selected = await detail.getAttribute("data-node-id")
    const nodes = (await readState(page)).nodes

    await page.getByTestId("maximise-toggle").click()
    await page.getByTestId("left-panel-toggle").click()
    await expect(page.getByTestId("graph-panel-left")).toHaveAttribute(
      "data-collapsed",
      "true",
    )

    const state = await readState(page)
    expect(state.mode).toBe("3d")
    expect(state.nodes).toBe(nodes)
    expect(state.highlighted).toBeGreaterThan(1)
    await expect(page.getByTestId("legend-toggle-Evidence")).toHaveAttribute(
      "data-hidden",
      "false",
    )
    // The evidence panel is still showing the same node.
    await expect(detail).toHaveAttribute("data-node-id", selected!)

    await page.keyboard.press("Escape")
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "false",
    )
    expect((await readState(page)).mode).toBe("3d")
    await expect(detail).toHaveAttribute("data-node-id", selected!)
  })
})

/**
 * Label sizing and decluttering (task 0053).
 *
 * The defect: 3D labels were world-space sprites, so their drawn size was a
 * function of distance to the camera and read as emphasis while encoding only
 * proximity. These specs run in the configuration the defect was found in --
 * 1600x1000, maximised, both panels collapsed -- and assert the two properties
 * that replace it: one label size, and no two labels drawn on top of each
 * other, while still labelling enough of the graph to read a fact off it.
 */
test.describe("graph view: labels", () => {
  test.describe.configure({ timeout: 120_000 })
  test.use({ viewport: { width: 1600, height: 1000 } })

  /**
   * A mounted scene, not merely a settled one.
   *
   * Switching mode remounts the canvas, and `settled` is published by the view
   * *around* it -- so it can still read `true` from the mode just left while
   * the new scene has not yet republished its introspection. Waiting for the
   * handle is what makes the difference observable.
   */
  async function waitForScene(page: Page) {
    await expect
      .poll(async () => page.evaluate(() => Boolean(window.__ariadneGraph)), {
        timeout: 30_000,
      })
      .toBe(true)
    await waitForSettled(page)
  }

  /** Maximised with both panels collapsed: the demo view, and the worst case. */
  async function openWide(page: Page) {
    await gotoGraph(page)
    await page.getByTestId("maximise-toggle").click()
    await page.getByTestId("left-panel-toggle").click()
    await page.getByTestId("right-panel-toggle").click()
    await expect(page.getByTestId("graph-panel-right")).toHaveAttribute(
      "data-collapsed",
      "true",
    )
    await waitForScene(page)
  }

  async function switchTo3d(page: Page) {
    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForScene(page)
    // The opening camera move runs after the layout stops, and the declutter
    // pass is only correct for the pose actually drawn -- so read the labels
    // once the scene has genuinely stopped changing, not merely settled once.
    await page.waitForTimeout(2000)
    await waitForSettled(page)
  }

  test("3D label size does not encode camera distance", async ({ page }) => {
    await openWide(page)
    await switchTo3d(page)

    // The premise: there really is depth for a size to have varied with.
    expect(
      await page.evaluate(() => window.__ariadneGraph?.depthSpread()),
    ).toBeGreaterThan(0)

    const drawn = (await readLabels(page)).filter((label) => label.visible)
    expect(drawn.length).toBeGreaterThan(1)

    const heights = drawn.map((label) => label.heightPx)
    // One size for every label, whatever its distance from the camera.
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.5)
    // ...and still legible rather than solved by shrinking to nothing.
    expect(Math.min(...heights)).toBeGreaterThan(9)
  })

  test("3D labels do not draw on top of each other", async ({ page }) => {
    await openWide(page)
    await switchTo3d(page)

    const drawn = (await readLabels(page)).filter((label) => label.visible)
    expect(drawn.length).toBeGreaterThan(1)

    const collisions: string[] = []
    for (let i = 0; i < drawn.length; i += 1) {
      for (let j = i + 1; j < drawn.length; j += 1) {
        if (labelsOverlap(drawn[i], drawn[j])) {
          collisions.push(`${drawn[i].id} / ${drawn[j].id}`)
        }
      }
    }
    expect(collisions).toEqual([])
  })

  test("3D still labels most of a small graph", async ({ page }) => {
    await openWide(page)
    await switchTo3d(page)

    const labels = await readLabels(page)
    const drawn = labels.filter((label) => label.visible)
    // The binding constraint: decluttering may not turn the default reading
    // view into an unlabelled blob. Hiding everything until hover would pass
    // the overlap spec above and be a worse view.
    expect(drawn.length / labels.length).toBeGreaterThan(0.6)
  })

  test("a selected node and its neighbours keep their labels in 3D", async ({
    page,
  }) => {
    await openWide(page)
    await switchTo3d(page)

    // Reopen the panels: selecting is what this is about, and the detail
    // panel is where the evidence the selection exists to check lives.
    await page.getByTestId("left-panel-toggle").click()
    await page.getByTestId("right-panel-toggle").click()
    await page.getByTestId("node-list-item").first().click()
    const detail = page.getByTestId("node-detail")
    await expect(detail).toHaveAttribute("data-node-id", /.+/)
    const selected = await detail.getAttribute("data-node-id")

    // Which labels survive a collision is decided by what the node means to
    // the current reading task, never by how near the camera it happens to be.
    await expect
      .poll(
        async () =>
          (await readLabels(page)).find((label) => label.id === selected)
            ?.visible,
      )
      .toBe(true)
  })

  test("2D labels every node, as it always has", async ({ page }) => {
    await openWide(page)
    expect((await readState(page)).mode).toBe("2d")

    const labels = await readLabels(page)
    expect(labels.length).toBeGreaterThan(1)
    expect(labels.every((label) => label.visible)).toBe(true)
  })

  test("the 3D fit still frames the graph with the new labels", async ({
    page,
  }) => {
    await openWide(page)
    const flat = await readCoverage(page)
    await switchTo3d(page)

    const solid = await readCoverage(page)
    expect(solid.inside).toBeCloseTo(1, 5)
    expect(solid.fill).toBeGreaterThan(flat.fill * 0.7)
  })
})

/**
 * Layout tuning, flow mode and process clustering (task 0054).
 *
 * The complaint: with a single 25-node process the view read as messy in both
 * modes, and the cause turned out to be that no force was configured at all --
 * no collision, stock link distance, stock charge. These specs run in the
 * configuration the complaint was made in (1600x1000, maximised) and assert
 * the properties that replace it. Overlap is counted, never eyeballed; the
 * flow direction is asserted as an ordering, never as a coordinate.
 */
test.describe("graph view: layout", () => {
  test.describe.configure({ timeout: 180_000 })
  test.use({ viewport: { width: 1600, height: 1000 } })

  async function waitForScene(page: Page) {
    await expect
      .poll(async () => page.evaluate(() => Boolean(window.__ariadneGraph)), {
        timeout: 30_000,
      })
      .toBe(true)
    await waitForSettled(page)
  }

  async function openWide(page: Page) {
    await gotoGraph(page)
    await page.getByTestId("maximise-toggle").click()
    await expect(page.getByTestId("graph-view")).toHaveAttribute(
      "data-maximised",
      "true",
    )
    await waitForScene(page)
  }

  async function switchTo3d(page: Page) {
    await page.getByTestId("mode-toggle").click()
    await expect.poll(async () => (await readState(page)).mode).toBe("3d")
    await waitForScene(page)
    await page.waitForTimeout(1500)
    await waitForSettled(page)
  }

  async function switchToFlow(page: Page) {
    await page.getByTestId("layout-toggle").click()
    await expect.poll(async () => (await readState(page)).layout).toBe("flow")
    await waitForScene(page)
  }

  /** A synthetic graph, so a structural claim can be made about known ids. */
  async function serveGraph(
    page: Page,
    graph: { nodes: unknown[]; edges: unknown[] },
  ) {
    await page.route("**/api/v1/graph", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ...graph, counts: {} }),
      }),
    )
  }

  function step(id: string, type = "ProcessStep") {
    return {
      id,
      type,
      label: `Node ${id}`,
      properties: {},
      evidence_ids: [],
      is_evidence: false,
    }
  }

  function link(type: string, source: string, target: string) {
    return { type, source, target, evidence_ids: ["e1"] }
  }

  /** One process, a straight chain of steps hung off it. */
  function chainGraph(prefix: string, length: number) {
    const nodes = [step(`${prefix}`, "Process")]
    const edges: ReturnType<typeof link>[] = []
    for (let i = 0; i < length; i += 1) {
      nodes.push(step(`${prefix}s${i}`))
      edges.push(link("part_of", `${prefix}s${i}`, prefix))
      if (i > 0) {
        edges.push(link("triggers", `${prefix}s${i - 1}`, `${prefix}s${i}`))
      }
    }
    return { nodes, edges }
  }

  test("the settled 2D layout keeps every node clear of every other", async ({
    page,
  }) => {
    await openWide(page)
    expect((await readState(page)).mode).toBe("2d")

    const positions = await readPositions(page)
    expect(positions.length).toBeGreaterThan(10)
    expect(overlappingPairs(positions)).toEqual([])
    // More than `COLLIDE_PADDING` of daylight between the closest two
    // surfaces. Stock d3-force leaves 2.4 here.
    expect(minSurfaceGap(positions)).toBeGreaterThan(8)
  })

  test("the settled 3D layout keeps every node clear of every other", async ({
    page,
  }) => {
    await openWide(page)
    await switchTo3d(page)

    const positions = await readPositions(page)
    expect(positions.length).toBeGreaterThan(10)
    expect(overlappingPairs(positions)).toEqual([])
    expect(minSurfaceGap(positions)).toBeGreaterThan(8)
  })

  test("force is the default layout; flow is an additional choice and persists", async ({
    page,
  }) => {
    await gotoGraph(page)
    expect((await readState(page)).layout).toBe("force")

    await switchToFlow(page)

    await page.reload()
    await expect(page.getByTestId("graph-canvas")).toBeVisible({
      timeout: 15_000,
    })
    await waitForScene(page)
    expect((await readState(page)).layout).toBe("flow")

    // ...and back: flow is offered alongside force, never instead of it.
    await page.getByTestId("layout-toggle").click()
    await expect.poll(async () => (await readState(page)).layout).toBe("force")
    await waitForScene(page)
    expect((await readState(page)).nodes).toBeGreaterThan(1)
  })

  test("flow mode lays the process out along one axis", async ({ page }) => {
    await serveGraph(page, chainGraph("p", 12))
    await openWide(page)
    await switchToFlow(page)

    expect((await readState(page)).dagLoops).toBe(0)
    const byId = new Map(
      (await readPositions(page)).map((node) => [node.id, node]),
    )
    for (let i = 1; i < 12; i += 1) {
      const before = byId.get(`ps${i - 1}`)
      const after = byId.get(`ps${i}`)
      expect(before, `ps${i - 1} is placed`).toBeTruthy()
      expect(after!.x, `ps${i} is laid out after ps${i - 1}`).toBeGreaterThan(
        before!.x,
      )
    }
  })

  /**
   * The point of flow mode, stated as a measurement.
   *
   * `dagMode` fixes one coordinate per layered node and leaves the other free,
   * so "is this laid out as a sequence?" is answerable as "is the layered axis
   * the long one?". The first attempt at this failed exactly here and looked
   * fine by every other assertion: the layers were on x as intended, but
   * `three-forcegraph`'s default `dagLevelDistance` is derived from node count
   * with no knowledge of the link distance, so it put them ~11 world units
   * apart while charge spread the free axis over 490 -- a left-to-right process
   * drawn as a tall narrow column. Nothing that asserted only ordering caught
   * it.
   */
  function extentOf(positions: NodePosition[], axis: "x" | "y" | "z") {
    const values = positions.map((node) => node[axis])
    return Math.max(...values) - Math.min(...values)
  }

  test("flow mode reads along the flow axis, not across it", async ({
    page,
  }) => {
    await openWide(page)
    await switchToFlow(page)

    const positions = await readPositions(page)
    expect(extentOf(positions, "x")).toBeGreaterThan(
      extentOf(positions, "y") * 2,
    )
  })

  test("flow mode reads along the flow axis in 3D as well", async ({
    page,
  }) => {
    await openWide(page)
    await switchTo3d(page)
    await switchToFlow(page)

    const positions = await readPositions(page)
    expect(extentOf(positions, "x")).toBeGreaterThan(
      extentOf(positions, "y") * 2,
    )
    expect(extentOf(positions, "x")).toBeGreaterThan(
      extentOf(positions, "z") * 2,
    )
  })

  test("switching layout reframes the camera", async ({ page }) => {
    // Force and flow put the same nodes in wholly different places. A mode
    // switch remounts the canvas and refits; a layout switch does neither, so
    // without an explicit refit the flow layout is framed for the force one
    // and its outermost nodes fall off the canvas.
    await openWide(page)
    await switchTo3d(page)
    await switchToFlow(page)
    await expect
      .poll(async () => (await readCoverage(page)).inside)
      .toBeCloseTo(1, 5)

    await page.getByTestId("layout-toggle").click()
    await expect.poll(async () => (await readState(page)).layout).toBe("force")
    await waitForScene(page)
    await expect
      .poll(async () => (await readCoverage(page)).inside)
      .toBeCloseTo(1, 5)
    expect((await readCoverage(page)).fill).toBeGreaterThan(0.5)
  })

  test("flow mode copes with a cyclic graph instead of throwing", async ({
    page,
  }) => {
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))

    const graph = chainGraph("p", 8)
    // Real process graphs contain cycles -- a rework loop is a cycle.
    graph.edges.push(link("triggers", "ps7", "ps2"))
    await serveGraph(page, graph)

    await openWide(page)
    await switchToFlow(page)

    const state = await readState(page)
    expect(state.settled).toBe(true)
    // The cycle is reported rather than swallowed or thrown.
    expect(state.dagLoops).toBeGreaterThan(0)
    await expect(page.getByTestId("flow-cycles")).toBeVisible()
    expect(errors).toEqual([])
  })

  test("flow mode works in 3D too", async ({ page }) => {
    await serveGraph(page, chainGraph("p", 10))
    await openWide(page)
    await switchTo3d(page)
    await switchToFlow(page)

    const state = await readState(page)
    expect(state.mode).toBe("3d")
    expect(state.settled).toBe(true)
    const byId = new Map(
      (await readPositions(page)).map((node) => [node.id, node]),
    )
    expect(byId.get("ps9")!.x).toBeGreaterThan(byId.get("ps0")!.x)
  })

  test("each process settles into its own island", async ({ page }) => {
    const parts = ["a", "b", "c"].map((prefix) => chainGraph(prefix, 8))
    const graph = {
      nodes: [
        ...parts.flatMap((part) => part.nodes),
        step("shared-role", "Role"),
      ],
      edges: [
        ...parts.flatMap((part) => part.edges),
        // A role every process touches: it belongs to no island, which is the
        // cross-process reach the clustering exists to make visible.
        ...["a", "b", "c"].map((prefix) =>
          link("owned_by", `${prefix}s0`, "shared-role"),
        ),
      ],
    }
    await serveGraph(page, graph)
    await openWide(page)

    const positions = await readPositions(page)
    expect(overlappingPairs(positions)).toEqual([])

    const centres = ["a", "b", "c"].map((prefix) => {
      const members = positions.filter((node) => node.id.startsWith(prefix))
      expect(members.length).toBe(9)
      const centre = {
        x: members.reduce((sum, node) => sum + node.x, 0) / members.length,
        y: members.reduce((sum, node) => sum + node.y, 0) / members.length,
        z: members.reduce((sum, node) => sum + node.z, 0) / members.length,
      }
      const spread = Math.max(
        ...members.map((node) =>
          Math.hypot(node.x - centre.x, node.y - centre.y, node.z - centre.z),
        ),
      )
      return { centre, spread }
    })

    // Islands: any two processes are further apart than either of them is
    // wide, so no member of one lands inside the other.
    for (let i = 0; i < centres.length; i += 1) {
      for (let j = i + 1; j < centres.length; j += 1) {
        const apart = Math.hypot(
          centres[i].centre.x - centres[j].centre.x,
          centres[i].centre.y - centres[j].centre.y,
          centres[i].centre.z - centres[j].centre.z,
        )
        expect(apart).toBeGreaterThan(
          Math.max(centres[i].spread, centres[j].spread),
        )
      }
    }
  })

  test("the tuned layout still settles at density", async ({ page }) => {
    // The 1200-node case from task 0050, re-asserted: a collision force runs
    // on every node on every tick, so this is the spec that says the tuning
    // did not buy spacing at the cost of never stopping.
    await page.route("**/api/v1/graph", (route) => {
      const size = 1200
      const nodes = Array.from({ length: size }, (_, index) => ({
        id: `n${index}`,
        type: index % 9 === 0 ? "Process" : "ProcessStep",
        label: `Node ${index}`,
        properties: {},
        evidence_ids: [],
        is_evidence: false,
      }))
      const edges = Array.from({ length: size * 2 - 2 }, (_, index) => ({
        type: "triggers",
        source: `n${index % (size - 1)}`,
        target: `n${(index * 7 + 1) % size}`,
        evidence_ids: ["e1"],
      }))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ nodes, edges, counts: {} }),
      })
    })

    const started = Date.now()
    await gotoGraph(page)
    const elapsed = Date.now() - started
    expect((await readState(page)).nodes).toBe(1200)
    expect((await readState(page)).settled).toBe(true)
    // Well inside the cooldown budget plus load: if the collision pass had
    // turned quadratic this is where it would show.
    expect(elapsed).toBeLessThan(60_000)
  })
})
