# Source search API route

`route.ts` retrieves ranked source passages within a chosen scope through docgen-search. POST validates a nonblank query, optional unique source IDs and facets, result limit, mode and hit kinds. Active reader access and same-origin checks precede the scoped `search` call.

POST `/api/knowledge/search` with query and scope filters, normally through `knowledgeClient.call("search", input)`. Forwards the search request and validates the typed service reply.

## Changes

New route exposes the search contract 2.1 `search` operation to browser callers.
