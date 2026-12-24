import { expect, test } from "@playwright/test";
const origin = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3001";
const retired = [
  ["GET", "/api/library/documents"],
  ["GET", "/api/library/runs"],
  ["GET", "/api/library/documents/synthetic-a"],
  ["GET", "/api/library/documents/synthetic-a/detail"],
  ["GET", "/api/library/documents/synthetic-a/source"],
  ["GET", "/api/library/documents/synthetic-a/pages/1"],
  ["GET", "/api/library/documents/synthetic-a/runs"],
  ["GET", "/api/library/synthetic-a/pdf"],
  ["POST", "/api/library/ask"],
  ["POST", "/api/library/prove"],
  ["GET", "/api/library/feedback"],
  ["POST", "/api/library/feedback"],
] as const;
test("retired API handlers return 404 for a signed reader", async ({ request }) => {
  expect(
    (
      await request.post("/api/auth/login", {
        headers: { origin },
        data: { email: "maya.patel@example.com", password: "demo" },
      })
    ).status(),
  ).toBe(200);
  for (const [method, path] of retired) {
    const reply = await request.fetch(path, { method, data: {}, headers: { origin }, maxRedirects: 0 });
    expect(reply.status(), `${method} ${path}`).toBe(404);
    expect(reply.headers().location).toBeUndefined();
  }
});
test("live DocGen and Skill Studio facades still answer", async ({ request }) => {
  expect(
    (
      await request.post("/api/auth/login", {
        headers: { origin },
        data: { email: "maya.patel@example.com", password: "demo" },
      })
    ).status(),
  ).toBe(200);
  for (const path of ["/api/library", "/api/library/skills"])
    expect((await request.get(path)).status(), path).toBe(200);
  expect(
    (
      await request.post("/api/library/search", {
        headers: { origin },
        data: { query: "Samples", assetIds: ["synthetic-a"] },
      })
    ).status(),
  ).toBe(200);
});
