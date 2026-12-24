# Review history API route

`route.ts` reads flagged tables and canonical feedback history through docgen-search. POST accepts optional source facets and unique document IDs from an active reader on the same origin. The `reviews` tool supplies flagged tables, canonical review state and feedback history.

POST `/api/knowledge/reviews` with review scope filters, normally through `knowledgeClient.call("reviews", input)`. Returns up to 500 feedback items with latest table review state read separately.

## Changes

New route exposes the search contract 2.1 `reviews` operation to browser callers.
