# Source table API route

`route.ts` reads a table’s content and check state through docgen-search. POST requires an active signed-in reader and one nonblank `table_id`, with no extra body fields. After checking the origin it calls `table` for printed markup, counts and automatic check status.

POST `/api/knowledge/table` with table ID, normally through `knowledgeClient.call("table", input)`. Uses the typed table request and a 40-second handler deadline.

## Changes

New route exposes the search contract 2.1 `table` operation to browser callers.
