# Knowledge browser tests

`knowledge.spec.ts` walks the Knowledge menu in Chromium using a synthetic loopback service and an isolated memory web app with local development authentication.

From `services/docgen-web`, run `npm run test:browser`. `playwright.config.ts` starts the service on `127.0.0.1:8022` and starts the web app on port 3001. Set `KNOWLEDGE_BROWSER_EXTERNAL=1` to use existing synthetic processes and `KNOWLEDGE_TEST_BASE_URL` to select their browser-visible origin. `npm run rehearse:knowledge` selects the read-only operator test against an already-running app. Browser output goes to `/tmp/docgen-web-browser-results`; screenshots, video and traces are disabled.

## Changes

New browser suite covers query-preserving redirects, narrow/wide reader layouts, Ask scope, child roles, sign-in and persistent table Review.

Reader walks include 1024×768, measure overlay and summary displacement within one pixel, and require zero browser console errors and failed requests.

The browser server uses Webpack with development effect replay disabled only for its isolated output directory. Synthetic routes compile before measurement; each navigation waits for unfinished requests to settle. Console errors and failed requests are recorded. Only `ERR_ABORTED` failures on `_rsc` URLs or requests marked as prefetch are excluded; other failures still fail the walk. `request-failure.ts` holds this predicate, covered by the unit suite.

Changes: Added a synthetic browser regression for rendered not-allowed pages with HTTP 403 and JSON API refusals.

The intake layout check measures the scanned badge and cell padding at 1280 pixels using synthetic catalog data.

The sample-question browser check opens the source AI dock, asks a synthetic suggestion in scope, resets without refetching, and hides suggestions when the source is removed from scope.

`benchmarks.spec.ts` checks administrator visibility, three denied personas, scheduled empty state, manual results, two viewport widths and 51-page gallery isolation. Use `npx playwright test --config playwright.benchmarks.config.ts`; the fixture creates synthetic objects at startup.

The benchmark suite also checks a one-page publication. Set `BENCHMARK_BROWSER_EXTERNAL=1` and `BENCHMARK_TEST_BASE_URL` to run its browser against an existing synthetic fixture. Its `BENCHMARK_FIXTURE_PORT` defaults to 3003; all fixture inputs are generated in memory.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
