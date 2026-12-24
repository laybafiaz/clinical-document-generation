# Web application tests

These suites check docgen-web server behavior, browser components and signed service boundaries using synthetic inputs.

- `api/`: signed web API routes.
- `auth/`: identity, sessions and access.
- `server/`: server-side request support.
- `agents/`: document-agent requests and streams.
- `documents/`: document data and author workflows.
- `docgen/`: document workspace.
- `knowledge/`: current `v2/` service/reader suites.
- `browser/`: Playwright walks through Knowledge pages.
- `assistant/`: platform assistant replies.
- `client/`: browser transport and URL helpers.
- `render/`: page, Word and template-faithful Word rendering.
- `support/`: synthetic services and test helpers.
- `fixtures/`: synthetic test data.
- `skills/`: skill authoring and review tests.
- `skill-sessions/`: skill authoring and test sessions tests.
- `library/`: published skill catalog and retained source support tests.
- `users/`: user records and administration tests.
- `data/`: database and object storage tests.
- `genai/`: model clients tests.
- `home/`: workspace landing payloads tests.
- `notifications/`: notification handling tests.
- `smoke.test.ts`: test-runner smoke check.
- `locks.test.ts`: per-item lock behavior.
- `theme.test.ts`: interface tokens and classes.

Run `npm test` from `services/docgen-web` for Vitest. Run `npm run test:browser` for the synthetic loopback browser suite; it is separate from the default unit suite. Source tests use synthetic contract-2 replies.

## Changes

Adds search contract 2.1, Sources reader, Review, role and synthetic browser coverage.
Document and Library suites use injected native service replies.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
