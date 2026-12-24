import { expect, it, vi } from "vitest";
import type { Query } from "@/server/data/query";
import { BenchmarkStore } from "@/server/benchmarks/store";
import { BenchmarkFilters } from "@/shared/api/benchmarks";
const cfg = { project: "synthetic-project", dataset: "ds_bench", location: "US", bucket: "synthetic-bucket" };
it("reads eight fixed dashboard sources with bounded parameters", async () => {
  const query = vi.fn<Query>(async () => []);
  const result = await new BenchmarkStore(cfg, query).read({ trigger: "manual", source: "a' OR TRUE", limit: 100 });
  expect(result.configured).toBe(true);
  const sql = query.mock.calls.map((c) => c[0]).join("\n");
  expect(new Set([...sql.matchAll(/v_dash_\w+/g)].map((m) => m[0])).size).toBe(8);
  expect(sql).not.toContain("a' OR TRUE");
  expect(sql).toContain("source = @source");
  expect(query.mock.calls.some((c) => c[1].source === "a' OR TRUE")).toBe(true);
  expect(sql).not.toMatch(/\.(gold|runs|predictions|documents|chunks)`/);
  expect(sql).toContain("COUNT(DISTINCT run_id)");
  expect(query.mock.calls.every((c) => c[0].includes("LIMIT"))).toBe(true);
  const targets = query.mock.calls.find((c) => c[0].includes("v_dash_targets"))!;
  expect(targets[1]).not.toHaveProperty("trigger");
  const inventory = query.mock.calls.find((c) => c[0].includes("v_dash_gold_detail"))!;
  expect(inventory[1]).not.toHaveProperty("trigger");
});
it("returns typed disabled and unavailable states", async () => {
  expect(
    (await new BenchmarkStore({ ...cfg, project: "" }, vi.fn()).read({ trigger: "schedule", limit: 100 })).configured,
  ).toBe(false);
  const query = vi.fn(async () => {
    throw new Error("private prediction");
  });
  expect(await new BenchmarkStore(cfg, query).read({ trigger: "schedule", limit: 100 })).toMatchObject({
    configured: true,
    available: false,
    reason: "unavailable",
  });
});
it("validates filters, identifiers and cursor scope", () => {
  expect(BenchmarkFilters.parse({}).trigger).toBe("schedule");
  for (const filters of [{ runId: "../" }, { limit: 501 }, { from: "bad" }])
    expect(() => BenchmarkFilters.parse(filters)).toThrow();
  expect(() => new BenchmarkStore({ ...cfg, dataset: "a`;DELETE" }, vi.fn())).toThrow();
});
it("uses selected rows for historical questions and regressions", async () => {
  const query = vi.fn<Query>(async () => []);
  await new BenchmarkStore(cfg, query).read({ trigger: "schedule", runId: "20261008T010000-abcdef123456", limit: 100 });
  expect(query.mock.calls.some((c) => c[0].includes("regression = TRUE"))).toBe(true);
  expect(query.mock.calls.some((c) => c[0].includes("v_dash_rows") && c[1].runId)).toBe(true);
});
it("paginates runs with a filter-bound cursor and excludes extra rows", async () => {
  const first = {
    run_id: "20261008T010000-abcdef123456",
    started_at: "2026-10-08T01:00:00Z",
    n: 2,
    errors: 0,
    total: 2,
  };
  const second = { ...first, run_id: "20261007T010000-abcdef123456", started_at: "2026-10-07T01:00:00Z" };
  const query = vi.fn<Query>(async (sql) => (sql.includes("WITH all_arms") ? [first, second] : []));
  const store = new BenchmarkStore(cfg, query);
  const data = await store.read({ trigger: "schedule", limit: 1 });
  expect(data.runs).toHaveLength(1);
  expect(data.nextCursor).toBeTruthy();
  await store.read({ trigger: "schedule", limit: 1, cursor: data.nextCursor! });
  expect(query.mock.calls.some((c) => c[1].id === first.run_id && c[0].includes("TIMESTAMP(@started)"))).toBe(true);
  await expect(store.read({ trigger: "manual", limit: 1, cursor: data.nextCursor! })).rejects.toThrow(
    "Invalid benchmark cursor",
  );
});
it("fails closed on incompatible dashboard scalar schemas", async () => {
  const query = vi.fn<Query>(async (sql) =>
    sql.includes("v_dash_targets")
      ? [{ metric: "answer_pass", arm: "unknown", outcome: "met", actual_value: 0.9 }]
      : [],
  );
  expect(await new BenchmarkStore(cfg, query).read({ trigger: "schedule", limit: 100 })).toMatchObject({
    available: false,
  });
});
it("selected historical run retains its artifact link and global score grain", async () => {
  const query = vi.fn<Query>(async () => []);
  const store = new BenchmarkStore(cfg, query);
  await store.read({ trigger: "manual", runId: "20261008T010000-abcdef123456", source: "synthetic", limit: 100 });
  const runQuery = query.mock.calls.find((c) => c[0].includes("WITH all_arms"))!;
  expect(runQuery[1].runId).toBe("20261008T010000-abcdef123456");
  expect(runQuery[1]).not.toHaveProperty("source");
});
it("current inventory bars count all questions independently of trigger and dates", async () => {
  const query = vi.fn<Query>(async () => []);
  await new BenchmarkStore(cfg, query).read({ trigger: "manual", from: "2026-10-08", limit: 100 });
  const inventory = query.mock.calls.find(
    (c) => c[0].includes("COUNT(DISTINCT question_id)") && c[0].includes("v_dash_gold_detail"),
  )!;
  expect(inventory).toBeTruthy();
  expect(inventory[1]).not.toHaveProperty("trigger");
  expect(inventory[1]).not.toHaveProperty("from");
});

it("validates source columns in inventory and retrieval schemas", async () => {
  const { sourceSchemas } = await import("@/server/benchmarks/schemas");
  const gold = {
    question_id: "synthetic",
    doc_id: "synthetic",
    source: "SYNTH-001",
    page: 1,
    status: "reviewed",
    revision: 1,
  };
  const retrieval = {
    run_id: "20261008T010000-abcdef123456",
    started_at: "2026-10-08T01:00:00Z",
    arm: "retrieval",
    source: "SYNTH-001",
    k: 1,
    recall_numerator: 1,
    recall_denominator: 2,
  };
  for (const [schema, row] of [
    [sourceSchemas.v_dash_gold_detail, gold],
    [sourceSchemas.v_dash_retrieval, retrieval],
  ] as const) {
    expect(schema.parse(row).source).toBe("SYNTH-001");
    expect(schema.safeParse({ ...row, source: 42 }).success).toBe(false);
  }
});
