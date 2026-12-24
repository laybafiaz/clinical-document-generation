# Evidence check API route

`route.ts` checks quoted evidence and numeric claims through docgen-search. POST accepts printed text, a document ID and a positive page number after checking the active reader and same-origin request. The `check` tool returns the numeric evidence verdicts for that page.

POST `/api/knowledge/check` with evidence-check input, normally through `knowledgeClient.call("check", input)`. Uses a 40-second handler deadline and validates the check schema.

## Changes

New route exposes the search contract 2.1 `check` operation to browser callers.
