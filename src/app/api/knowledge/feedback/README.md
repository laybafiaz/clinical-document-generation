# Feedback API route

`route.ts` records a chunk, table or answer vote through docgen-search. POST checks the active reader, target kind and ID, a vote of 1 or -1 and an optional bounded comment. It refuses supplied user identity and calls `feedback` with the signed email after the same-origin check.

POST `/api/knowledge/feedback` with feedback target, vote and optional comment, normally through `knowledgeClient.call("feedback", input)`. Adds the signed-in user’s email; caller-supplied `user` is refused.

## Changes

New route exposes the search contract 2.1 `feedback` operation to browser callers.
