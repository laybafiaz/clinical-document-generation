# Source catalog API route

`route.ts` lists source metadata, including loaded and parked documents through docgen-search. POST validates optional document IDs, collections, document types and intake values for an active signed-in reader. Its `documents` call supplies the catalog, including loaded and parked sources.

POST `/api/knowledge/documents` with catalog filters, normally through `knowledgeClient.call("documents", input)`. Uses a 40-second handler deadline and validates the documents schema.

## Changes

New route exposes the search contract 2.1 `documents` operation to browser callers.
