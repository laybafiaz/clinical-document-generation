# Search contract 2 and Sources tests

These synthetic suites exercise search contract 2.3, signed web routes, Sources reading, source Ask and Quality Review.

- `contract.test.ts`: generated tool types and contract checks.
- `client.test.ts`: service client behavior.
- `routes.test.ts`: signed tool routes and session-derived identity.
- `service.test.ts`: complete source index assembly.
- `boundary.test.ts`: production and chosen-source boundaries.
- `cutover.test.ts`: service dependencies and source imports stay within the contract 2 boundary.
- `ground.test.ts`: Ground access and scoped evidence.
- `sources.test.tsx`: URL facets and empty scope.
- `search.test.tsx`: grouped search and explicit empty scope.
- `navigation.test.ts`: source links and printed passages.
- `navigation-shell.test.ts`: Knowledge rail order, breadcrumbs and path-specific page names.
- `new-document.test.tsx`: loaded source selection, document creation arguments and catalog failure.
- `workspace-search.test.tsx`: scope-preserving suggestions.
- `controller.test.tsx`: selected-page loading before full indexes.
- `document.test.tsx`: safe printed HTML and merged-cell rows.
- `pager.test.tsx`: page positions and jump validation.
- `split.test.tsx`: dragging, cancellation, keyboard sizing, stored widths and narrow layouts.
- `proof.test.tsx`: PDF geometry and stale-reply cancellation.
- `figures.test.tsx`: safe figure names.
- `assets.test.ts`: single-lookup image access, conditional caching, byte validation and generated PNG integrity.
- `prefetch.test.ts`: bounded prefetch and identity resets.
- `ask.test.tsx`: printed citations and checked numbers.
- `dock.test.tsx`: independent source conversation state.
- `review.test.tsx`: table feedback and preserved automatic flags.
- `shell.test.tsx`: Knowledge roles and breadcrumbs.
- `ui-fixes.test.tsx`: mounted tree loading, topbar sizing, catalog, Review and row-passage regressions.
- `request-failure.test.ts`: narrow canceled Next request classification.
- `standards.test.tsx`: ALPHA notice and approval attribution.
- `benchmarks.test.tsx`: administrator-only access.
- `overlays.test.tsx`: nested focus layers and focus return.
- `synthetic.ts`: synthetic tool replies.
- `server.ts`: synthetic loopback HTTP service.
- `render.tsx`: React rendering harness.

From `services/docgen-web`, run `npm test -- tests/knowledge/v2`. Start the synthetic browser service with `npx tsx tests/knowledge/v2/server.ts`; it listens on `127.0.0.1:8022`. Contract generation is checked separately with `npm run search-contract:check`.

## Changes

New suites verify the service boundary, complete reader indexes, cancellation, bounded proof/images and canonical Review.
They also check that empty source scopes never widen and production dependencies never construct direct knowledge stores.

Mounted suites exercise menus, modal focus and cleanup, timed toasts, catalog navigation, search retries and cancellation, reader paging, persistent conversations and ambiguous review replies. The large-index suite enumerates 400 pages and 1,200 chunks without ranked search.

Changes: Added mounted UI regressions and synthetic window-count, response-bound, row-passage and singular-label tests.

Window tests require one read for a 10-page document and four concurrent reads for 400 pages. They preserve catalog completeness checks, assemble printed content from chunks and test the narrow aborted-request exclusion.

Mounted regressions cover printed chunk HTML without another read, section-path fallback, catalog loading in Ask, unreadable-page labels, and single review calls through effect replay and filter changes.

`suggestions.test.tsx` mounts Ask and the source AI dock with synthetic questions and verifies scope filtering, group limits, click-to-ask, loading and empty states, and debounced requests per distinct scope, aborts, all-loaded request omission, 50-scope cache eviction, late-reply isolation and cache reuse through effect replay. The synthetic loopback service supplies sample questions for browser checks.

Cutover suites check contract 2 dependencies and source selection; shell navigation checks now live beside Sources tests.
