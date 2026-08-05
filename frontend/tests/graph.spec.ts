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
}

async function readState(page: Page): Promise<GraphState> {
  const raw = await page
    .getByTestId("graph-canvas")
    .getAttribute("data-graph-state")
  return JSON.parse(raw ?? "{}")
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

    const box = (await page.getByTestId("graph-canvas").boundingBox())!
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

    const canvas = page.getByTestId("graph-canvas")
    const box = (await canvas.boundingBox())!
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

    const canvas = page.getByTestId("graph-canvas")
    const box = (await canvas.boundingBox())!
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
