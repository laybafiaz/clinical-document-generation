# Unit Ground route

`route.ts` finds evidence for one document unit without changing its content. It checks the session, `docgen.generate` action and document read access.

POST `/api/units/{unitId}/ground` with an optional text `query`. Otherwise the query comes from the section heading, expectation and current content. The caller can save selected evidence later through `/action`.

## Changes

Replaces bundled retrieval with scoped search and exact chunk reads from the document’s chosen Sources.
Adds same-origin and query-type checks with typed error responses.
