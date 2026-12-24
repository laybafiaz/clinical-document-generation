# Sample questions route

`POST /api/knowledge/suggestions` returns sample questions for the documents in the library. An optional `doc_ids` list narrows to loaded documents. The signed, same-origin route validates the request and checks Knowledge access before calling the search service; the upstream client validates the reply.

Questions are operator-provided data stored beside knowledge data, never bundled into the web application. Use `knowledgeClient.call("suggestions", {})` to fetch once per Ask panel load, then match all source ids against the current loaded-document scope.
