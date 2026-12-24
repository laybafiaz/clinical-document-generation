import type { BigQuery } from "@google-cloud/bigquery";
import { describe, expect, it } from "vitest";
import { bigQueryQuery, parameterTypes, QUERY_LIMITS } from "@/server/data/query";

type Page = [Record<string, unknown>[], { pageToken?: string } | undefined];

// A BigQuery client that records the job it was asked for and answers the pages it was given.
function fakeClient(pages: Page[], onCancel = () => {}) {
  const calls: Record<string, unknown>[] = [];
  let served = 0;
  const job = {
    getQueryResults: async () => pages[served++],
    cancel: async () => {
      onCancel();
      return [];
    },
  };
  const client = {
    createQueryJob: async (options: Record<string, unknown>) => (calls.push(options), [job]),
  } as unknown as BigQuery;
  return { client, calls };
}

describe("parameterTypes", () => {
  it("types an array from its first value (number, boolean, else STRING; empty is STRING), integers as INT64, floats as FLOAT64, the rest as STRING", () => {
    expect(
      parameterTypes({
        docId: "a",
        page: 3,
        score: 0.5,
        flag: true,
        none: null,
        labels: ["x"],
        vector: [0.1, 0.2],
        pages: [1, 2],
        flags: [true],
        none2: [],
      }),
    ).toEqual({
      docId: "STRING",
      page: "INT64",
      score: "FLOAT64",
      flag: "BOOL",
      none: "STRING",
      labels: ["STRING"],
      vector: ["FLOAT64"],
      pages: ["FLOAT64"],
      flags: ["BOOL"],
      none2: ["STRING"],
    });
  });
});

describe("bigQueryQuery", () => {
  it("runs one job with the limits, in the dataset's location, and reads every page", async () => {
    const { client, calls } = fakeClient([
      [[{ a: 1 }], { pageToken: "p2" }],
      [[{ a: 2 }], undefined],
    ]);
    const rows = await bigQueryQuery(client, "us-east4")("SELECT 1", { docId: "d" });
    expect(rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(calls[0]).toMatchObject({
      query: "SELECT 1",
      params: { docId: "d" },
      types: { docId: "STRING" },
      useLegacySql: false,
      location: "us-east4",
      jobTimeoutMs: QUERY_LIMITS.jobTimeoutMs,
      maximumBytesBilled: QUERY_LIMITS.maximumBytesBilled,
    });
  });

  it("refuses a result past the row limit with a 413 and cancels the job", async () => {
    let cancelled = 0;
    const big = Array.from({ length: QUERY_LIMITS.maxRows + 1 }, (_, i) => ({ i }));
    const { client } = fakeClient([[big, undefined]], () => cancelled++);
    await expect(bigQueryQuery(client, "us-east4")("SELECT 1", {})).rejects.toMatchObject({
      status: 413,
      code: "result_too_large",
    });
    expect(cancelled).toBe(1);
  });
});
