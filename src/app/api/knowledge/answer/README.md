# Answer API route

`route.ts` generates and records a source-scoped answer through docgen-search. POST requires an active reader, a nonblank question and valid optional source scope or conversation ID. It rejects body-supplied identity, delegates the signed email to the `answer` tool and allows 120 seconds for completion.

POST `/api/knowledge/answer` with question and scope, normally through `knowledgeClient.call("answer", input)`. Uses a 120-second handler deadline and adds the signed-in user’s email; caller-supplied `user` is refused.

## Changes

New route exposes the search contract 2.1 `answer` operation to browser callers.
