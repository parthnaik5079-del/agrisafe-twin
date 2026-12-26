import { test, expect } from "@playwright/test";

test("navigation, configuration and fast analysis exports", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const nav = page.locator("aside.sidebar nav");
  for (const name of [
    "Simulator",
    "Compare systems",
    "Test scenarios",
    "Simulation history",
    "Reports",
    "Documentation",
    "Overview",
  ]) {
    await nav.getByRole("button", { name, exact: true }).click();
    await expect(page.locator("h1")).toBeVisible();
  }
  await page.getByRole("button", { name: "Model settings" }).click();
  await page.getByLabel("Graphics quality").selectOption("Performance");
  await page.getByLabel("Developer performance monitoring").check();
  await expect(page.getByText(/Backend CPU/)).toBeVisible();
  await nav.getByRole("button", { name: "Test scenarios" }).click();
  await page.getByRole("button", { name: /Normal driving/ }).click();
  await expect(page.getByRole("heading", { name: "Simulator" })).toBeVisible();
  await page.getByRole("button", { name: "Road & load" }).click();
  await page
    .getByLabel(/Run duration/)
    .first()
    .fill("3");
  await page
    .getByLabel(/Brake trigger time/)
    .first()
    .fill("0.5");
  await page.getByLabel("Execution").selectOption("fast");
  await page.getByRole("button", { name: "Run physics simulation" }).click();
  await expect(page.getByText("Run result", { exact: true })).toBeVisible({
    timeout: 60000,
  });
  await expect(
    page
      .getByText("Did not stop", { exact: true })
      .or(page.getByText(/Simulated brake distance/)),
  ).toBeVisible();
  const history = await request.get("http://127.0.0.1:18000/api/simulations");
  const id = (await history.json())[0].id;
  const csv = await request.get(
    "http://127.0.0.1:18000/api/reports/" + id + "/csv",
  );
  const pdf = await request.get(
    "http://127.0.0.1:18000/api/reports/" + id + "/pdf",
  );
  expect(await csv.text()).toContain("time_s");
  expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  expect(errors).toEqual([]);
});

test("interactive controls and stream reconnection", async ({ page }) => {
  let connections = 0;
  const created: string[] = [];
  const updated: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/simulations$/.test(request.url())
    )
      created.push(request.url());
    if (
      request.method() === "PUT" &&
      /\/api\/simulations\/[^/]+\/config$/.test(request.url())
    )
      updated.push(request.url());
  });
  await page.routeWebSocket(/\/ws\/simulation\//, (ws) => {
    connections++;
    if (connections === 1) {
      ws.close();
      return;
    }
    ws.connectToServer();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page
    .locator("aside.sidebar nav")
    .getByRole("button", { name: "Simulator" })
    .click();
  await page.getByRole("button", { name: "Run physics simulation" }).click();
  await expect.poll(() => connections).toBeGreaterThan(1);
  await page.getByTitle("Pause").click();
  await page.getByTitle("Start / resume").click();
  await page.keyboard.press("w");
  page.once("dialog", (d) => d.accept());
  await page.getByTitle("Reset run").click();
  await expect(page.getByText("No run measured")).toBeVisible();
  await page.getByRole("button", { name: "Run physics simulation" }).click();
  await expect(page.getByTitle("Pause")).toBeVisible();
  await expect.poll(() => updated.length).toBe(1);
  expect(created.length).toBe(1);
  await page.getByTitle("Stop", { exact: true }).click();
});

test("comparison and saved reports use recorded results", async ({
  page,
  request,
}) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const nav = page.locator("aside.sidebar nav");
  await nav.getByRole("button", { name: "Compare systems" }).click();
  await page.getByRole("button", { name: /Load proportional/ }).click();
  await page.getByRole("button", { name: "Run comparison" }).click();
  await expect(
    page.getByText("Measured comparison", { exact: true }),
  ).toBeVisible({ timeout: 90000 });
  await page.getByLabel("Chart metric").selectOption("max_roll_deg");
  const link = page.getByRole("link", { name: "Export PDF" });
  const url = await link.getAttribute("href");
  expect(url).toBeTruthy();
  const report = await request.get(url!);
  expect((await report.body()).subarray(0, 4).toString()).toBe("%PDF");
  await nav.getByRole("button", { name: "Simulation history" }).click();
  await expect(page.getByText("Saved experiments")).toBeVisible();
  await nav.getByRole("button", { name: "Reports" }).click();
  await expect(page.getByText("Simulation summary")).toBeVisible();
});

test("configuration and manual controls reach the physics stream", async ({
  page,
}) => {
  const controls: { throttle: number; brake: number; steering: number }[] = [];
  const errors: string[] = [];
  let connected = false;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => {
      try {
        if (JSON.parse(frame.payload.toString()).type === "connected")
          connected = true;
      } catch {
        /* Other sockets may carry non-JSON messages. */
      }
    });
    socket.on("framesent", (frame) => {
      try {
        const data = JSON.parse(frame.payload.toString());
        if (data.controls) controls.push(data.controls);
      } catch {
        /* Other sockets may carry non-JSON messages. */
      }
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page
    .locator("aside.sidebar nav")
    .getByRole("button", { name: "Simulator" })
    .click();
  const mass = page
    .locator("label.field")
    .filter({ hasText: "Tractor mass" })
    .locator('input[type="number"]');
  await mass.fill("999999");
  await mass.blur();
  await expect(mass).toHaveValue("12000");
  await mass.fill("4200");
  await mass.blur();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add", exact: true }),
  ).toBeDisabled();
  await page.getByTitle("Remove trailer").last().click();
  await page.getByTitle("Remove trailer").last().click();
  await page.getByRole("button", { name: "Road & load" }).click();
  await page.getByLabel("Road geometry").selectOption("curved");
  await page.getByLabel("Surface", { exact: true }).selectOption("wet asphalt");
  await page.getByLabel("Strategy").selectOption("proportional");
  const duration = page
    .locator("label.field")
    .filter({ hasText: "Run duration" })
    .locator('input[type="number"]');
  await duration.fill("40");
  await duration.blur();
  await page.getByLabel("Camera view").selectOption("Top");
  await page.getByLabel("Graphics quality").selectOption("Performance");
  await page.getByRole("button", { name: "Run physics simulation" }).click();
  await expect(page.getByTitle("Pause")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector(".status-pill")?.textContent),
    )
    .toBe("running");
  await expect.poll(() => connected).toBeTruthy();
  for (const key of ["w", "s", "a", "d", "Space"]) {
    await page.keyboard.down(key);
    await page.keyboard.up(key);
  }
  await expect.poll(() => controls.some((c) => c.throttle === 1)).toBeTruthy();
  await expect.poll(() => controls.some((c) => c.brake === 1)).toBeTruthy();
  await expect.poll(() => controls.some((c) => c.steering === -1)).toBeTruthy();
  await expect.poll(() => controls.some((c) => c.steering === 1)).toBeTruthy();
  await expect
    .poll(() => controls.at(-1))
    .toEqual({ throttle: 0, brake: 0, steering: 0 });
  await page.getByRole("button", { name: "Emergency brake" }).click();
  await expect.poll(() => controls.at(-1)?.brake).toBe(1);
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  await page.getByTitle("Stop", { exact: true }).click();
  await expect(
    page.getByText("stopped", { exact: true }).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
