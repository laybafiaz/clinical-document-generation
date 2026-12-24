# Web API route tests

These suites exercise signed web routes, validation, access refusals and persisted application behavior.

- `registry.test.ts`: route registry coverage.
- `document-*.test.ts`: document access, decisions, sharing, files and exports.
- `documents-*.test.ts`: document creation and generation inputs.
- `skill-*.test.ts`: skill authoring, testing and lifecycle routes.
- `skills.test.ts`: skill API routes.
- `auth.test.ts`: sign-in API routes.
- `users.test.ts`: user administration routes.
- `assistant.test.ts`: assistant route behavior.
- `home.test.ts`: workspace landing routes.
- `library.test.ts`: published skill catalog routes.
- `notifications.test.ts`: notification routes.

From `services/docgen-web`, run `npm test -- tests/api`. The suites use synthetic or injected dependencies.

## Changes

Native route tests assert signed access, scoped evidence and feedback. Browser cutover tests assert removed Library handlers return 404.
Affected document route tests inject synthetic native catalog replies.

Benchmark API tests verify all four canonical personas, unauthenticated refusal and denial before dashboard or object reads.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
