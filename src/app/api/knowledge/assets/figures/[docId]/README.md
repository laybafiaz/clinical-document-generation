# Document figure routes

This dynamic segment groups named figure images for one source document.

`[name]/route.ts` implements GET `/api/knowledge/assets/figures/{docId}/{name}`. Encode the document ID with `sourceFigureUrl`; membership is checked against that document’s reads.

## Changes

Adds the named figure handler under this document segment.
