import { isAbortedNextRequest } from "./request-failure";
import { test, expect, type Page, type Request } from "@playwright/test";
async function signIn(page: Page, email = "maya.patel@example.com") {
  const reply = await page.request.post("/api/auth/login", {
    headers: { origin: process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3001" },
    data: { email, password: "demo" },
  });
  expect(reply.status()).toBe(200);
}
test.beforeAll(async ({ playwright }) => {
  if (process.env.KNOWLEDGE_REHEARSAL === "1") return;
  const origin = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3001";
  const request = await playwright.request.newContext({ baseURL: origin });
  try {
    const login = await request.post("/api/auth/login", {
      headers: { origin },
      data: { email: "maya.patel@example.com", password: "demo" },
    });
    expect(login.status()).toBe(200);
    for (const path of [
      "/knowledge/sources",
      "/knowledge/sources/search?q=Samples",
      "/knowledge/sources/synthetic-a",
      "/knowledge/quality/review",
    ])
      expect((await request.get(path)).status()).toBe(200);
  } finally {
    await request.dispose();
  }
});
for (const path of ["/library", "/playground", "/playground/synthetic-a"])
  test(`query preserving redirect ${path}`, async ({ request }) => {
    const reply = await request.get(`${path}?type=report&type=memo&q=a%2Bb&empty=&unknown=%C3%A9`, { maxRedirects: 0 });
    expect(reply.status()).toBe(307);
    const target = new URL(reply.headers().location, "http://localhost:3001");
    expect(target.pathname).toBe(
      path.includes("synthetic-a") ? "/knowledge/sources/synthetic-a" : "/knowledge/sources",
    );
    expect(target.searchParams.getAll("type")).toEqual(["report", "memo"]);
    expect(target.searchParams.get("q")).toBe("a+b");
    expect(target.searchParams.get("empty")).toBe("");
    expect(target.searchParams.get("unknown")).toBe("é");
  });
for (const width of [1440, 1280, 1100, 1024])
  test(`synthetic source walk at ${width}`, async ({ page }) => {
    const consoleErrors: string[] = [],
      failedRequests: string[] = [];
    const pending = new Set<Request>();
    let lastActivity = Date.now();
    page.on("request", (request) => {
      pending.add(request);
      lastActivity = Date.now();
    });
    const finished = (request: Request) => {
      pending.delete(request);
      lastActivity = Date.now();
    };
    page.on("requestfinished", finished);
    page.on("requestfailed", finished);
    const settle = () =>
      expect.poll(() => pending.size === 0 && Date.now() - lastActivity >= 500, { timeout: 30000 }).toBe(true);
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("requestfailed", (request) => {
      if (!isAbortedNextRequest(request))
        failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`);
    });
    await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
    await signIn(page);
    await page.goto("/knowledge/sources");
    await expect(page.getByRole("heading", { name: "Sources", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Synthetic source", exact: true })).toBeVisible();
    await settle();
    await page.goto("/knowledge/sources/search?q=Samples");
    await expect(page.getByRole("link", { name: "Open page", exact: true })).toBeVisible();
    await settle();
    await page.getByRole("link", { name: "Open page", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Synthetic source", exact: true })).toBeVisible();
    await expect(page.getByTestId("proof-box")).toHaveCount(1);
    await expect(page.getByRole("combobox", { name: "Document find mode", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Document find kind", exact: true })).toBeVisible();
    const image = page.getByAltText("Printed source page 1");
    await expect(image).toBeVisible();
    const box = await image.boundingBox();
    expect(box!.width).toBeGreaterThan(200);
    const highlight = await page.getByTestId("proof-box").boundingBox();
    expect(Math.abs(highlight!.x - (box!.x + box!.width * 0.1))).toBeLessThan(2);
    expect(Math.abs(highlight!.y - (box!.y + box!.height * 0.1))).toBeLessThan(2);
    expect(Math.abs(highlight!.width - box!.width * 0.1)).toBeLessThan(2);
    await settle();
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.getByAltText("Printed source page 2")).toBeVisible();
    await expect(page.getByTestId("proof-box")).toHaveCount(0);
    await settle();
    await page.goBack();
    await expect(page.getByTestId("proof-box")).toHaveCount(1);
    await settle();
    await page.getByRole("tab", { name: "Tables", exact: true }).click();
    await settle();
    const summary = page.locator("summary").filter({ hasText: "Synthetic values" });
    const summaryBefore = await summary.boundingBox();
    await summary.click();
    await expect(summary.locator("..")).toHaveAttribute("open", "");
    const summaryAfter = await summary.boundingBox();
    expect(Math.abs(summaryAfter!.y - summaryBefore!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(summaryAfter!.x - summaryBefore!.x)).toBeLessThanOrEqual(1);
    await expect(page.getByText("One printed value needs review.", { exact: true })).toBeVisible();
    const reader = page.locator(".viewer-split");
    const readerBefore = await reader.boundingBox();
    await page.getByRole("button", { name: "Full page", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Source page 1", exact: true })).toBeVisible();
    const readerDuring = await reader.boundingBox();
    for (const dimension of ["x", "y", "width", "height"] as const)
      expect(Math.abs(readerDuring![dimension] - readerBefore![dimension])).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Source page 1", exact: true })).toHaveCount(0);
    const readerAfter = await reader.boundingBox();
    for (const dimension of ["x", "y", "width", "height"] as const)
      expect(Math.abs(readerAfter![dimension] - readerBefore![dimension])).toBeLessThanOrEqual(1);
    await settle();
    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
test("reader Ask and explicit empty result scope", async ({ page }) => {
  await signIn(page);
  await page.goto("/knowledge/sources");
  await page.getByRole("textbox", { name: "Ask sources", exact: true }).fill("What was measured?");
  await page.getByRole("button", { name: "Send source question", exact: true }).click();
  await expect(page.getByText("Samples were measured [1].", { exact: false })).toBeVisible();
  let emptySearchCalls = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/api/knowledge/search") || req.url().endsWith("/api/knowledge/answer")) emptySearchCalls++;
  });
  await page.goto("/knowledge/sources/search?q=Samples&docs=");
  await expect(page.getByText("No readable sources match this scope.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send source question", exact: true })).toBeDisabled();
  expect(emptySearchCalls).toBe(0);
});
test("direct child roles and alpha pages", async ({ page }) => {
  await signIn(page, "jordan.lee@example.com");
  const refused = await page.goto("/knowledge/quality/benchmarks");
  expect(refused?.status()).toBe(403);
  await page.goto("/knowledge/standards/style");
  await expect(page.getByText("Alpha: in testing", { exact: false })).toBeVisible();
  await signIn(page, "alex.rivera@example.com");
  await page.goto("/knowledge/quality/benchmarks");
  await expect(page.getByRole("heading", { name: "Benchmarks" })).toBeVisible();
  await page.goto("/knowledge/quality/review");
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
});
test("anonymous followed redirect needs sign-in", async ({ page }) => {
  await page.goto("/library");
  await expect(page).toHaveURL(/\/login/);
});
test("read-only route entry @operator", async ({ page }) => {
  await signIn(page);
  await page.goto("/knowledge/sources");
  await expect(page.getByRole("heading", { name: "Sources", exact: true })).toBeVisible();
});

test("table review persists while the automatic flag stays visible", async ({ page }) => {
  await signIn(page);
  await page.goto("/knowledge/quality/review");
  await page.getByRole("button", { name: "Review table", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Synthetic values", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Report a problem", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Synthetic values", exact: true }).getByRole("alert")).toContainText(
    "Describe the problem",
  );
  await page.getByRole("textbox", { name: "Comment", exact: true }).fill("Synthetic value needs checking.");
  await page.getByRole("button", { name: "Report a problem", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Confirm problem report", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send problem report", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Synthetic values", exact: true })).toHaveCount(0);
  await expect(page.getByText(/problem reported/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Synthetic values", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Feedback", exact: true }).click();
  await expect(page.getByText("Synthetic value needs checking.", { exact: true })).toBeVisible();
});
test("denied page routes render forbidden HTML with 403 and API refusals stay JSON", async ({ page }) => {
  await signIn(page);
  const response = await page.goto("/knowledge/quality/benchmarks");
  expect(response!.status()).toBe(403);
  expect(response!.headers()["content-type"]).toContain("text/html");
  await expect(page.getByRole("heading", { name: "Not allowed", exact: true })).toBeVisible();
  const api = await page.request.post("/api/knowledge/read", {
    headers: { origin: "http://foreign.invalid" },
    data: { doc_id: "synthetic-a", pages: [1, 2] },
  });
  expect(api.status()).toBe(403);
  expect(api.headers()["content-type"]).toContain("application/json");
  expect((await api.json()).error.code).toBe("cross_origin");
});

test("intake badge retains table padding at 1280", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.route("**/api/knowledge/documents", async (route) => {
    const { synthetic } = await import("../knowledge/v2/synthetic");
    const reply = synthetic.documentsReply();
    await route.fulfill({ json: { documents: [{ ...reply.documents[0], intake: "scanned" }] } });
  });
  await page.goto("/knowledge/sources");
  const badge = page.getByText("scanned", { exact: true }).last();
  await expect(badge).toBeVisible();
  const geometry = await badge.evaluate((element) => {
    const cell = element.closest("td")!;
    const a = element.getBoundingClientRect(),
      b = cell.getBoundingClientRect();
    return {
      width: b.width,
      rightPadding: b.right - a.right,
      requiredPadding: parseFloat(getComputedStyle(cell).paddingRight),
    };
  });
  expect(geometry.width).toBeGreaterThanOrEqual(112);
  expect(geometry.rightPadding).toBeGreaterThanOrEqual(geometry.requiredPadding - 1);
});

test("sample questions load once and ask within the source dock scope", async ({ page }) => {
  await signIn(page);
  let suggestionCalls = 0;
  const answers: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/knowledge/suggestions")) suggestionCalls++;
    if (request.url().endsWith("/api/knowledge/answer")) answers.push(request.postDataJSON());
  });
  await page.goto("/knowledge/sources?dock=open");
  await expect(page.getByRole("heading", { name: "Questions to try", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "What does this synthetic source describe?", exact: true }).click();
  await expect(page.getByText("Samples were measured [1].", { exact: false })).toBeVisible();
  expect(answers).toEqual([{ question: "What does this synthetic source describe?", doc_ids: ["synthetic-a"] }]);
  await expect(page.getByRole("heading", { name: "Questions to try", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Questions to try", exact: true })).toBeVisible();
  expect(suggestionCalls).toBe(1);
  await page.getByRole("button", { name: "1 source in scope", exact: true }).click();
  await page.getByRole("checkbox", { name: "Synthetic source", exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Questions to try", exact: true })).toHaveCount(0);
  expect(suggestionCalls).toBe(1);
});
