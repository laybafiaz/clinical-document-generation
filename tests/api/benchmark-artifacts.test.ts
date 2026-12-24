import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/benchmarks/runs/[runId]/artifacts/[...path]/route";
import { makeDeps, setDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { testConfig } from "../support/env";
import { seedRoster, request } from "../support/skills";
const context = { params: Promise.resolve({ runId: "20261008T010000-abcdef123456", path: ["gallery.html"] }) };
afterEach(() => setDeps(undefined));
it("test_gallery_403_before_storage", async () => {
  const read = vi.fn(async () => ({ body: Buffer.from("<p>synthetic</p>"), contentType: "text/html" }));
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { benchmarkArtifacts: { read } as never });
  setDeps(deps);
  const r = await seedRoster(deps);
  expect(
    (await GET(new Request("http://localhost:3001/api/benchmarks/runs/x/artifacts/gallery.html"), context)).status,
  ).toBe(401);
  for (const user of [r.sarah, r.maya, r.jordan])
    expect(
      (await GET(request("/api/benchmarks/runs/x/artifacts/gallery.html", "GET", r.cookie(user)), context)).status,
    ).toBe(403);
  expect(read).not.toHaveBeenCalled();
  const response = await GET(
    request("/api/benchmarks/runs/x/artifacts/gallery.html", "GET", r.cookie(r.alex)),
    context,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private,no-store");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
});
it("returns safe artifact failures without logging stored content", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const deps = makeDeps(testConfig(), new MemoryDatabase(), {
      benchmarkArtifacts: {
        read: vi.fn(async () => {
          throw new Error("PRIVATE CONTENT");
        }),
      } as never,
    });
    setDeps(deps);
    const r = await seedRoster(deps);
    const reply = await GET(request("/api/benchmarks/runs/x/artifacts/gallery.html", "GET", r.cookie(r.alex)), context);
    expect(reply.status).toBe(503);
    expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE CONTENT");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE CONTENT");
  } finally {
    log.mockRestore();
    warn.mockRestore();
  }
});
