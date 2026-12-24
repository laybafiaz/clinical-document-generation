# Document page image routes

This dynamic segment groups rendered page images for one source document.

`[page]/route.ts` implements GET `/api/knowledge/assets/pages/{docId}/{page}`. Use `sourcePageUrl` to encode the document ID and select a one-based page.

## Changes

Adds the protected page handler under this document segment.
