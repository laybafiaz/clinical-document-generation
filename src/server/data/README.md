# Data queries

This folder provides the web server's persistence, object storage and bounded SQL helpers.

- `index.ts`: chooses the configured database and object-store implementations and exports shared types.
- `bigquery.ts`: implements versioned persistence and parameter binding for the application database.
- `query.ts`: implements parameterized SQL with location, billing, timeout and result-size limits.
- `gcs.ts`: implements private GCS and in-memory object stores with safe object-name segments.
- `memory.ts`: implements the in-memory database for local use and synthetic tests.
- `values.ts`: normalizes scalar, date and JSON values returned by persistence reads.

`bigQueryQuery(client, location, wrapIntegers = false)` in `query.ts` returns a `Query` function called as `query(sql, params)`. Pass the dataset's location. Pass `true` for benchmark reads so BigQuery INT64 values arrive as wrappers and benchmark normalization can reject values outside JavaScript's safe integer range before precision is lost. Omit the third argument for existing callers that expect numeric values.

For example, the benchmark adapter uses `bigQueryQuery(client, config.location, true)`. From `services/docgen-web`, validate the helper and its benchmark caller:

```sh
npx vitest run tests/benchmarks/store-cloud.test.ts tests/benchmarks/metrics.test.ts
npm run typecheck
```

The bounded query helper supports integer wrappers for benchmark reads. Existing callers keep their prior numeric behavior; benchmark normalization rejects unsafe precision.
