# Web API generation scripts

These scripts generate the public web API description and the external search service types.

- `openapi.ts`: writes `public/openapi.json` from the web route registry and schemas.
- `search-contract.ts`: writes `src/shared/knowledge/v2/generated.ts` from the canonical search schema.
- `setup-corpus.sh`: retained optional corpus setup script for the older retrieval path.

From `services/docgen-web`, run `npm run openapi` for the web description and `npm run search-contract` for search types. `npm run openapi:check` and `npm run search-contract:check` compare committed output without writes. The current Sources service path does not use `setup-corpus.sh`.

## Changes

New `search-contract.ts` generates types for all eleven search contract 2 tools.
The web generator now includes Knowledge schemas and the updated route registry.

Search contract generation includes the additive suggestions tool, which supplies sample questions for the documents in the library.

The OpenAPI generator publishes typed benchmark query parameters, nullable dashboard state and the protected artifact route.
