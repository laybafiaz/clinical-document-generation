# Shared web test helpers

These helpers provide synthetic identities, settings, API requests and source replies for web tests.

- `nativeSources.ts`: injected `SearchClient` with synthetic catalog, read and search replies.
- `env.ts`: development and IAP test configurations.
- `jwt.ts`: local keys and signed IAP assertions.
- `skills.ts`: seeded users and request/parameter builders.
- `server-only.ts`: test replacement for the server-only marker.

Import helpers from `tests/support`. Pass `nativeSources` as the `searchV2` dependency to `makeDeps` when a test needs chosen source metadata or evidence. These files are helpers, not independent test suites.

## Changes

New `nativeSources.ts` supplies synthetic search contract 2.1 responses for document and agent tests.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
