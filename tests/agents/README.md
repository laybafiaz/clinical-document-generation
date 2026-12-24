# Document agent client tests

These tests validate requests, plans and streams between docgen-web and docgen-agents.

- `contract.test.ts`: contract version, schema limits and accepted envelopes.
- `request.test.ts`: generation requests and chosen-source catalog checks.
- `request-kinds.test.ts`: section kinds and invalid declarations.
- `client.test.ts`: authenticated streams, event ordering, deadlines and cleanup.
- `plan.test.ts`: generation-plan validation.
- `planFixture.ts`: synthetic generation-plan data.

From `services/docgen-web`, run `npm test -- tests/agents`. The suites construct generation plans, chosen-source catalogs and controlled event streams while faking HTTP and identity-token providers.

## Changes

`request.test.ts` adds service-catalog checks for native document types, unknown or parked sources and inactive readers.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
