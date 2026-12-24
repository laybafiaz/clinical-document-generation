# Source read API route

`route.ts` reads source sections, chunks and printed HTML through docgen-search. POST requires an active reader and a document ID with exactly one section ID, section path, chunk-ID list or ordered page range. It sends that validated selection to `read` after the same-origin check.

POST `/api/knowledge/read` with document ID and read selectors, normally through `knowledgeClient.call("read", input)`. Validates the read request and forwards cancellation to the service.

## Changes

New route exposes the search contract 2.1 `read` operation to browser callers.
