import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/benchmarks/route";
import { makeDeps, setDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { testConfig } from "../support/env";
import { seedRoster, request } from "../support/skills";
afterEach(() => setDeps(undefined));
it("allows only the canonical administrator before reading", async () => {
  const read = vi.fn(async () => ({ configured: false, available: false }));
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { benchmarks: { read } as never });
  setDeps(deps);
  const r = await seedRoster(deps);
  expect((await GET(new Request("http://localhost:3001/api/benchmarks"))).status).toBe(401);
  for (const user of [r.sarah, r.maya, r.jordan])
    expect((await GET(request("/api/benchmarks", "GET", r.cookie(user)))).status).toBe(403);
  expect(read).not.toHaveBeenCalled();
  const reply = await GET(request("/api/benchmarks?source=SYNTH-001", "GET", r.cookie(r.alex)));
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({ configured: false });
  expect(read).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ source: "SYNTH-001" }));
});
it("rejects malformed filters with a safe client error", async () => {
  const read = vi.fn();
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { benchmarks: { read } as never });
  setDeps(deps);
  const r = await seedRoster(deps);
  expect((await GET(request("/api/benchmarks?limit=501", "GET", r.cookie(r.alex)))).status).toBe(400);
  expect(read).not.toHaveBeenCalled();
});
