import { test, expect, type Page } from "@playwright/test";
const runId = "20261008T010000-abcdef123456";
async function login(page: Page, email = "alex.rivera@example.com") {
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers: { origin: process.env.BENCHMARK_TEST_BASE_URL ?? "http://localhost:3003" },
        data: { email, password: "demo" },
      })
    ).status(),
  ).toBe(200);
}
for (const width of [1440, 1024])
  test(`scheduled empty and manual inspection at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    await page.goto("/knowledge/quality/benchmarks");
    await expect(page.getByRole("heading", { name: "Benchmarks", exact: true })).toBeVisible();
    await expect(page.getByText("No runs for this trigger. no data")).toBeVisible();
    await page.getByRole("combobox", { name: "Trigger", exact: true }).selectOption("manual");
    await page.getByRole("textbox", { name: "Source", exact: true }).fill("SYNTH-001");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/trigger=manual/);
    expect(new URL(page.url()).searchParams.get("source")).toBe("SYNTH-001");
    await expect(page.getByRole("textbox", { name: "Source", exact: true })).toHaveValue("SYNTH-001");
    await expect(page.getByRole("cell", { name: "SYNTH-001", exact: true })).toHaveCount(2);
    await expect(page.getByText("n=2; errors/total 0/2").first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Gallery", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
test("all non-administrator roles denied before object reads", async ({ page }) => {
  for (const email of ["maya.patel@example.com", "sarah.chen@example.com", "jordan.lee@example.com"]) {
    await login(page, email);
    expect((await page.goto("/knowledge/quality/benchmarks"))?.status()).toBe(403);
    expect((await page.request.get(`/api/benchmarks/runs/${runId}/artifacts/gallery.html`)).status()).toBe(403);
    expect((await page.request.get("/api/benchmarks")).status()).toBe(403);
  }
});
test("sandboxed 51-page gallery loads images with no external requests", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (r) => {
    if (
      !r.url().startsWith(process.env.BENCHMARK_TEST_BASE_URL ?? "http://localhost:3003") &&
      !r.url().startsWith("data:")
    )
      external.push(r.url());
  });
  await login(page);
  await page.goto("/knowledge/quality/benchmarks?trigger=manual");
  const frame = page.frameLocator('iframe[title="Run evidence gallery"]');
  await expect(frame.getByRole("heading", { name: "Synthetic gallery" })).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(51);
  await expect
    .poll(() =>
      frame
        .locator("img")
        .evaluateAll(
          (images) =>
            images.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length,
        ),
    )
    .toBe(51);
  await expect(frame.locator("body")).toHaveAttribute("data-isolated", "yes");
  await frame.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(frame.locator("body")).toHaveAttribute("data-filtered", "yes");
  expect(await page.locator("body").getAttribute("data-compromised")).toBeNull();
  expect(external).toEqual([]);
});
test("single-page synthetic gallery uses the same private sandbox", async ({ page }) => {
  await login(page);
  await page.goto("/knowledge/quality/benchmarks?trigger=manual&runId=20261008T020000-abcdef123456");
  const frame = page.frameLocator('iframe[title="Run evidence gallery"]');
  await expect(frame.getByRole("heading", { name: "Synthetic single-page gallery" })).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(1);
  await expect
    .poll(() =>
      frame
        .locator("img")
        .evaluateAll(
          (images) =>
            images.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length,
        ),
    )
    .toBe(1);
  expect(await page.locator("iframe").getAttribute("sandbox")).toBe("allow-scripts");
});
