# benchmarks

This folder contains synthetic tests and the browser fixture for the administrator benchmark dashboard and private galleries.

- `store.test.ts`: injects SQL query replies to test view selection, filters, schemas, nullable rows and run pagination.
- `store-cloud.test.ts`: fakes the BigQuery client and job results to verify billing, location and integer-wrapper settings.
- `metrics.test.ts`: uses synthetic counts and scalar wrappers to test rates, aggregation and precision rejection.
- `artifacts.test.ts`: fakes run-prefix lookup and object reads with hashed manifests, gallery HTML and PNG bytes.
- `view.test.tsx`: renders dashboard panels with synthetic score, target and inventory rows and checks gallery sandbox attributes.
- `server.ts`: serves the real web app with an in-memory database, synthetic benchmark replies and a fake private object store.
- `bootstrap.mjs`: resolves Next's server-only marker for the standalone fixture process.

From `services/docgen-web`, run the unit fixtures:

```sh
npx vitest run tests/benchmarks
```

Run the browser fixture with `playwright.benchmarks.config.ts` in the Linux image matching the locked Playwright version. From the repository root:

```sh
docker run --rm --ipc=host -v "$PWD":/work -w /work/services/docgen-web \
  -e NEXT_TELEMETRY_DISABLED=1 -e PUPPETEER_SKIP_DOWNLOAD=1 \
  mcr.microsoft.com/playwright:v1.63.0-noble \
  bash -euo pipefail -c 'npm ci && npx playwright test -c playwright.benchmarks.config.ts'
```

The configuration starts `server.ts` through `bootstrap.mjs` and runs `tests/browser/benchmarks.spec.ts`. The fixture fakes cloud data and storage while exercising real administrator routes, source filters and single-page and 51-page gallery isolation. This change adds these benchmark fixtures and the dedicated browser configuration.

Credential-free benchmark tests. Store tests inspect fixed SQL views, parameters, nullable metrics, schemas and run pagination. Artifact tests build synthetic manifests and check access boundaries. View tests cover score denominators and independent scheduled targets. `server.ts` builds a 51-page synthetic gallery in a fake object store for the dedicated browser suite.

Cloud-client tests verify the 1 GB cap, location and integer wrappers. Current-inventory queries aggregate all matching question ids before applying display limits. The fixture serves synthetic data only; GET `/__fixture/stop` closes its custom server.

The fake object store publishes separate single-page and 51-page runs with generation-bound manifests. Both galleries pass the real-browser sandbox check.

Source filters are parameterized, and synthetic inventory and retrieval rows use `source`. The browser suite checks the URL filter and rendered Source columns.
