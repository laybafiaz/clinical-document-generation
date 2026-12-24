# Source figure image routes

The `[docId]/[name]/` route serves a named figure from a readable source.

GET `/api/knowledge/assets/figures/{docId}/{name}` using `sourceFigureUrl`. The server checks the loaded catalog document and filename before the search service resolves the confined figure asset.

## Changes

New figure route accepts protected PNG, JPEG and GIF images after membership and format checks.
