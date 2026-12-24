# Authentication and page access tests

These tests validate sign-in, signed sessions, identity assertions and access decisions before rendering.

- `gate.test.ts`: protected paths and pre-render access.
- `proxy.test.ts`: gate decision responses.
- `rbac.test.ts`: canonical personas, page grants and action grants.
- `login.test.ts`: IAP and password sign-in.
- `demo.test.ts`: development sign-in roster.
- `iap.test.ts`: IAP assertion validation.
- `principal.test.ts`: signed identities and active-account checks.
- `session.test.ts`: cookie signing, expiry and tamper refusal.

From `services/docgen-web`, run `npm test -- tests/auth`. Tests create roster users, signed cookies and identity assertions with controlled clocks and token verification.

## Changes

Adds Knowledge child-page and protected-image gate checks.
Login and grant expectations now include Review, Standards and administrator-only Benchmarks.

Changes: Proxy regression checks distinguish HTTP 403 page rewrites from JSON API refusals.

Action expectations include the administrator-only `benchmark.read` grant.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
