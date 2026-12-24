# Document server tests

These suites cover document records, chosen sources, unit storage, generation results and citable evidence.

- `evidence.test.ts`: chosen-source search and exact reads.
- `library-evidence-route.test.ts`: document evidence route access.
- `sources.test.ts`: selected source validation.
- `agentGeneration.test.ts`: generation results and stored units.
- `agentActivity.test.ts`: safe agent progress payloads.
- `store.test.ts`: versioned document persistence.
- `units.test.ts`: versioned unit persistence.
- `canvasSkill.test.ts`: stored skill conversion.

From `services/docgen-web`, run `npm test -- tests/documents`. These suites create versioned document and unit records in memory and inject catalog, search, read and generation responses.

## Changes

Evidence tests now use service-backed catalog, scoped search and exact chunk replies.
The evidence route tests inject the synthetic source client.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
