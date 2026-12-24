# Knowledge API routes

These signed browser routes expose search contract 2 tools and protected source images. POST handlers validate same-origin input; answer and feedback identity comes from the session.

- `documents/`: source catalog, including loaded and parked documents.
- `version/`: search service and contract metadata.
- `search/`: ranked source passages.
- `read/`: source sections, chunks and printed HTML.
- `table/`: table content and check state.
- `page/`: PDF-word proof geometry.
- `check/`: evidence and numeric checks.
- `answer/`: source-scoped recorded answers.
- `reviews/`: flagged tables and feedback history.
- `feedback/`: source feedback recording.
- `assets/`: protected page and figure bytes.

Use `knowledgeClient.call` from `@/lib/knowledge/client` to POST to `/api/knowledge/{tool}`. Use the asset URL helpers for images. Upstream URLs and credentials stay on the server.

## Changes

New handlers connect all eleven search contract 2 tools to the signed web boundary and add image proxies.

- `suggestions/`: sample questions for the documents in the library, optionally narrowed by document ids.
