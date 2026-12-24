# Search contract 2 web schemas

These definitions connect docgen-web to the canonical search contract 2.3 schema and model the Sources reader.

- `generated.ts`: generated external OpenAPI types; never edit by hand.
- `types.ts`: tool names, requests, replies and schema aliases.
- `schemas.ts`: runtime request, reply and error validation.
- `model.ts`: source document, section, chunk, table and page projections.
- `standards.ts`: illustrative Standards lifecycle states and approval attribution.

Generate contract types with `npm run search-contract` from `services/docgen-web`. Check freshness with `npm run search-contract:check` and check the public web API with `npm run openapi:check`. Import `ToolRequest`, `ToolResponse` and `Schema` from `@/shared/knowledge/v2/types`.

## Changes

Adds generated types and runtime guards for all eleven search contract 2.3 tools.
Reader models and Standards lifecycle validation are new in this package.

Generated types and runtime reply guards include optional metadata-only page-window section summaries.

The additive suggestions tool returns sample questions built from the sections and tables of the documents in scope, plus an optional hand-written file. Curated matches show first. Generated types and runtime guards include optional `origin` values and a merged reply bound of 528 questions.
