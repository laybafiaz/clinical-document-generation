# Search version API route

`route.ts` reads search service metadata and supported tools through docgen-search. POST accepts an empty object from an active signed-in reader on the same origin. It calls `version` to report the contract ID, available tools and service build metadata.

POST `/api/knowledge/version` with empty JSON object, normally through `knowledgeClient.call("version", input)`. Provides contract and tool metadata through the signed web boundary.

## Changes

New route exposes the search contract 2.1 `version` operation to browser callers.
