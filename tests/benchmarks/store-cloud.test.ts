import { expect, it, vi } from "vitest";
const { createQueryJob, results } = vi.hoisted(() => ({
  results: vi.fn(async (options: unknown) => {
    void options;
    return [[], null];
  }),
  createQueryJob: vi.fn(),
}));
vi.mock("@google-cloud/bigquery", () => ({
  BigQuery: class {
    createQueryJob = createQueryJob;
  },
}));
import { BenchmarkStore } from "@/server/benchmarks/store";
it("bounds the separate benchmark client at the configured location", async () => {
  createQueryJob.mockImplementation(async () => [{ getQueryResults: results, cancel: vi.fn() }]);
  const store = new BenchmarkStore({
    project: "synthetic-project",
    dataset: "ds_bench",
    location: "US",
    bucket: "synthetic-bucket",
  });
  await store.read({ trigger: "schedule", limit: 100 });
  for (const [options] of createQueryJob.mock.calls)
    expect(options).toMatchObject({
      location: "US",
      maximumBytesBilled: "1000000000",
      jobTimeoutMs: 25000,
      useLegacySql: false,
    });
  expect(results.mock.calls.length).toBeGreaterThan(0);
  expect(results.mock.calls[0][0]).toMatchObject({ wrapIntegers: true, autoPaginate: false });
});
