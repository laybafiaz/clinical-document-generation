import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import proxy from "@/proxy";
import { createSession } from "@/server/auth/session";
import type { Database } from "@/server/data/bigquery";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps } from "@/server/deps";
import type { User } from "@/server/users/store";
import { testConfig } from "../support/env";

const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const SITE = "https://docgen.example.com";
const broken: Database = {
  insert: async () => {
    throw new Error("BigQuery unavailable");
  },
  insertMany: async () => {
    throw new Error("BigQuery unavailable");
  },
  insertUnlessExists: async () => {
    throw new Error("BigQuery unavailable");
  },
  insertIfCurrent: async () => {
    throw new Error("BigQuery unavailable");
  },
  current: async () => {
    throw new Error("BigQuery unavailable");
  },
  history: async () => {
    throw new Error("BigQuery unavailable");
  },
};

afterEach(() => {
  setDeps(undefined);
  vi.restoreAllMocks();
});

describe("proxy", () => {
  it("turns the gate's decisions into responses with the standard headers", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(maya, "seed");
    setDeps(deps);
    const page = await proxy(new NextRequest(`${SITE}/skills`));
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toBe(`${SITE}/login`);
    const api = await proxy(new NextRequest(`${SITE}/api/skills`));
    expect(api.status).toBe(401);
    expect(api.headers.get("cache-control")).toBe("no-store");
    expect(await api.json()).toEqual({ error: { code: "not_authenticated", message: "Not signed in." } });
    const cookie = `docforge_session=${createSession(deps.config, maya).token}`;
    expect((await proxy(new NextRequest(`${SITE}/skills`, { headers: { cookie } }))).status).toBe(200);
    expect((await proxy(new NextRequest(`${SITE}/login`))).status).toBe(200);
  });
  it("answers 503 and logs one line when the decision itself fails", async () => {
    const deps = makeDeps(testConfig(), broken);
    setDeps(deps);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const cookie = `docforge_session=${createSession(deps.config, maya).token}`;
    const api = await proxy(new NextRequest(`${SITE}/api/skills`, { headers: { cookie, "x-request-id": "trace-9" } }));
    expect(api.status).toBe(503);
    expect(api.headers.get("x-request-id")).toBe("trace-9");
    expect(api.headers.get("retry-after")).toBe("10");
    expect(await api.json()).toEqual({ error: { code: "unavailable", message: "DocGen is temporarily unavailable. Try again in a moment." } });
    const page = await proxy(new NextRequest(`${SITE}/skills`, { headers: { cookie } }));
    expect(page.status).toBe(503);
    expect(page.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    // The store logs its own failed refresh; the proxy's lines are the ones carrying a status.
    const lines = logged.mock.calls.map((call) => JSON.parse(call[0] as string) as Record<string, unknown>);
    const proxyLines = lines.filter((line) => line.status === 503);
    expect(proxyLines).toHaveLength(2);
    expect(proxyLines[0]).toMatchObject({ requestId: "trace-9", method: "GET", path: "/api/skills", status: 503, error: "Error: BigQuery unavailable" });
    expect(typeof proxyLines[0].stack).toBe("string");
    expect(proxyLines[1]).toMatchObject({ method: "GET", path: "/skills", status: 503 });
  });
});

it("rewrites denied pages to the not-allowed page with 403 while API refusals stay JSON", async () => {
  const deps = makeDeps(testConfig(), new MemoryDatabase());
  await deps.users.append(maya, "seed");
  setDeps(deps);
  const cookie = `docforge_session=${createSession(deps.config, maya).token}`;
  const page = await proxy(new NextRequest(`${SITE}/knowledge/quality/benchmarks`, { headers: { cookie } }));
  expect(page.status).toBe(403);
  expect(page.headers.get("x-middleware-rewrite")).toBe(`${SITE}/not-allowed`);
  expect(page.headers.get("content-type") || "").not.toContain("application/json");
  const api = await proxy(new NextRequest(`${SITE}/api/knowledge/read`));
  expect(api.status).toBe(401);
  expect(api.headers.get("content-type")).toContain("application/json");
});
