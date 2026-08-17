import { expect, type Page, test } from "@playwright/test"
import { DATA_LAYER_GAP } from "@/components/Graph/forces"
import { SPINE_TYPES } from "@/components/Graph/model"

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
    await expect(page.getByTestId("legend-toggle-Step")).toBeVisible()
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
      .filter({ hasText: "Does the returned item pass inspection?" })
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
        type: index % 7 === 0 ? "Process" : "Step",
        label: `Node ${index}`,
        properties: {},
        evidence_ids: [],
        is_evidence: false,
      }))
      const edges = Array.from({ length: size - 1 }, (_, index) => ({
        type: "then",
        source: `n${index}`,
        target: `n${index + 1}`,
        properties: {},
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

    // A node 3D actually draws. 3D shows the tree only (docs/process-model.md
    // §9), so selecting whatever happens to sort first in 2D -- the `Process`
    // root, which is deliberately off the spine -- would make this a spec about
    // list ordering rather than about the selection surviving the switch.
    const onSpine = page.locator(
      '[data-testid="node-list-item"][data-node-type="Step"]',
    )
    await onSpine.first().click()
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

  /**
   * What the third axis is *for* (docs/process-model.md §9), asserted in two
   * halves because either one alone is satisfiable by accident.
   *
   * This spec used to assert only `depthSpread() > 0`, and it passed on
   * floating-point noise: it measured 7.5e-7 world units, because every fork
   * in the gold tree is two-way and the old spine was therefore planar by
   * coincidence. A spec that reports safety it does not provide is worse than
   * no spec.
   */
  test("the 3D layout is genuinely three-dimensional", async ({ page }) => {
    const depthSpread = () =>
      page.evaluate(() => window.__ariadneGraph?.depthSpread())

    await goto3d(page)
    // Half one: the tree is a *surface*. Reingold-Tilford is planar, so with
    // nothing drilled into there is no depth at all -- and that is a claim,
    // not an absence.
    expect((await depthSpread())!).toBeLessThan(1)

    // Half two: drilling into a decision extrudes its data dependencies off
    // that surface, by a real distance rather than a rounding error.
    await page
      .getByTestId("node-list-item")
      .filter({ hasText: "Does the returned item pass inspection?" })
      .first()
      .click()
    await waitForSettled(page)
    expect((await depthSpread())!).toBeGreaterThan(DATA_LAYER_GAP * 0.9)
  })

  /**
   * The drill-down's claim (task 0068): opening a `Decision` shows the data it
   * cannot be made without -- the transitive closure under its predicate --
   * classified exactly as `readiness.py` classifies it. The set itself is
   * pinned against the shared fixture in `model.test.ts`; what this adds is
   * that the running app actually draws and lists it.
   */
  test("a decision drills down to the data it cannot be made without", async ({
    page,
  }) => {
    await goto3d(page)
    const treeOnly = (await readState(page)).nodes

    await page
      .getByTestId("node-list-item")
      .filter({ hasText: "Does the returned item pass inspection?" })
      .first()
      .click()
    await waitForSettled(page)

    // The three inspection criteria, plus the warehouse role they are all
    // sourced from: four nodes that were not on the tree.
    expect((await readState(page)).nodes).toBe(treeOnly + 4)

    const dependencies = page.getByTestId("dependency-item")
    await expect(dependencies).toHaveCount(3)
    // Nothing but a person holds any of them, which is why this decision is
    // blocked rather than automatable.
    for (const badge of await page.getByTestId("element-class").all()) {
      await expect(badge).toHaveAttribute("data-element-class", "human-only")
    }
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
    const size = 1200
    const nodes = Array.from({ length: size }, (_, index) => ({
      id: `n${index}`,
      // Both spine types and a non-spine one, so the split below is doing
      // real work rather than being true by the mock's accident.
      type: index % 9 === 0 ? "Process" : index % 3 === 0 ? "Decision" : "Step",
      label: `Node ${index}`,
      properties: {},
      evidence_ids: [],
      is_evidence: false,
    }))
    const edges = Array.from({ length: size * 2 - 2 }, (_, index) => ({
      type: "then",
      source: `n${index % (size - 1)}`,
      target: `n${(index * 7 + 1) % size}`,
      properties: {},
      evidence_ids: ["e1"],
    }))
    await page.route("**/api/v1/graph", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ nodes, edges, counts: {} }),
      }),
    )

    // 3D draws the tree only (docs/process-model.md §9): every spine node
    // reaches the scene and the `Process` roots do not. Derived from
    // `SPINE_TYPES` itself and from the mock's own composition, so neither the
    // number nor the rule behind it can silently drift away from the model.
    const spineNodes = nodes.filter((node) => SPINE_TYPES.has(node.type))
    const onSpine = spineNodes.length
    expect(onSpine).toBeGreaterThan(0)
    expect(onSpine).toBeLessThan(size) // the mock does exercise the split
    // ...and it exercises it across more than one spine type, so an
    // implementation keying off a single hardcoded type is caught.
    expect(new Set(spineNodes.map((node) => node.type)).size).toBeGreaterThan(1)

    await goto3d(page)
    const state = await readState(page)
    expect(state.nodes).toBe(onSpine)
    expect(state.settled).toBe(true)

    // This mock is deliberately *not* a tree -- its edges give most nodes
    // several parents and plenty of cycles -- and Reingold-Tilford relies on
    // the one-parent invariant. It still draws, as a spanning forest, and it
    // says so rather than presenting the result as the process's shape.
    await expect(page.getByTestId("tree-violations")).toBeVisible()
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
