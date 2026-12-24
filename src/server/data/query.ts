import type { BigQuery, Job } from "@google-cloud/bigquery";
import { HttpError } from "../errors";
import { withTimeout } from "../limits";

// Parameterized, read-only SQL against one BigQuery location, for the knowledge layer: joins, UNNEST, JSON
// functions and ML.GENERATE_EMBEDDING, which the system of record's Database (bigquery.ts) deliberately has no
// room for. One job per call, the dataset's location, a bytes-billed cap, a job timeout, and a bounded read:
// more than QUERY_LIMITS.maxRows rows or maxBytes of JSON is a 413 and the job is cancelled. Nothing here
// writes; the one INSERT the knowledge layer makes (feedback) is a parameterized statement run through this
// same function, which is what keeps every value out of the SQL text.
export type Row = Record<string, unknown>;
export type QueryParam = string | number | boolean | null | string[] | number[] | boolean[];
export type QueryParams = Record<string, QueryParam>;
export type Query = (sql: string, params: QueryParams) => Promise<Row[]>;

export const QUERY_LIMITS = {
  startTimeoutMs: 10_000,
  jobTimeoutMs: 25_000,
  readTimeoutMs: 30_000,
  pageSize: 1_000,
  maxRows: 30_000,
  maxBytes: 12 * 1024 * 1024,
  maximumBytesBilled: "1000000000",
} as const;

// BigQuery infers parameter types for scalars but never for an array: an array's element type comes
// from its first value (a number is FLOAT64, a boolean is BOOL, anything else is STRING), and an empty
// array is typed STRING, the harmless default, since BigQuery needs a type even with no values to read
// one from (no caller sends an empty numeric array; list filters omit empty arrays instead).
export function parameterTypes(params: QueryParams): Record<string, string | string[]> {
  const types: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      const first = value[0];
      types[key] = [typeof first === "number" ? "FLOAT64" : typeof first === "boolean" ? "BOOL" : "STRING"];
    } else if (typeof value === "number") types[key] = Number.isInteger(value) ? "INT64" : "FLOAT64";
    else if (typeof value === "boolean") types[key] = "BOOL";
    else types[key] = "STRING";
  }
  return types;
}

async function readAll(job: Job, wrapIntegers: boolean): Promise<Row[]> {
  const rows: Row[] = [];
  let pageToken: string | undefined;
  let bytes = 0;
  do {
    const [page, next] = await job.getQueryResults({
      autoPaginate: false,
      maxResults: QUERY_LIMITS.pageSize,
      timeoutMs: QUERY_LIMITS.jobTimeoutMs,
      parseJSON: true,
      wrapIntegers,
      ...(pageToken ? { pageToken } : {}),
    });
    bytes += Buffer.byteLength(JSON.stringify(page));
    if (rows.length + page.length > QUERY_LIMITS.maxRows || bytes > QUERY_LIMITS.maxBytes) {
      throw new HttpError(413, "result_too_large", "The query result exceeds the browser reading limit.");
    }
    rows.push(...(page as Row[]));
    pageToken = (next as { pageToken?: string } | undefined)?.pageToken;
  } while (pageToken);
  return rows;
}

export function bigQueryQuery(client: BigQuery, location: string, wrapIntegers = false): Query {
  return async (sql, params) => {
    const [job] = await withTimeout(
      client.createQueryJob({
        query: sql,
        params,
        types: parameterTypes(params),
        useLegacySql: false,
        location,
        jobTimeoutMs: QUERY_LIMITS.jobTimeoutMs,
        maximumBytesBilled: QUERY_LIMITS.maximumBytesBilled,
      }),
      QUERY_LIMITS.startTimeoutMs,
    );
    try {
      return await withTimeout(readAll(job, wrapIntegers), QUERY_LIMITS.readTimeoutMs);
    } catch (error) {
      await withTimeout(job.cancel(), 2_000).catch(() => undefined);
      throw error;
    }
  };
}
