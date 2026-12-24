# Page proof API route

`route.ts` returns PDF-point geometry for a source page and optional passage through docgen-search. POST checks reader access, a document ID, a positive bounded page number and optional passage text. The `page` tool returns PDF-word proof metadata rather than image bytes.

POST `/api/knowledge/page` with document ID, page and optional passage, normally through `knowledgeClient.call("page", input)`. Returns JSON page proof through the service; image bytes use the assets route.

## Changes

New route exposes the search contract 2.1 `page` operation to browser callers.
