# Shared web types and schemas

These modules define types and runtime schemas that browser and server code can import together.

- `api/`: browser API requests, replies and route registry.
- `knowledge/`: source-service types, reader models and feedback vocabulary.
- `email.ts`: common email normalization.
- `skillFiles.ts`: the file types and size a skill upload takes.

Import shared definitions through `@/shared`. Generate external search types with `npm run search-contract` and the public web API with `npm run openapi` from `services/docgen-web`.

## Changes

Adds search contract 2.1 projections and updates the web route registry for Knowledge and retired source endpoints.
Check both generated outputs after interface changes.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
