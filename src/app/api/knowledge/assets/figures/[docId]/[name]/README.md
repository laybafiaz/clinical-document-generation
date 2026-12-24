# Named source figure route

`route.ts` serves one figure image after verifying that it belongs to a loaded source document.

GET `/api/knowledge/assets/figures/{docId}/{name}` through `sourceFigureUrl`. `fetchFigure` checks the filename, loaded document and image bytes, then preserves ETags with `Cache-Control: private, max-age=3600`.

## Changes

Adds a signed figure proxy with an 8 MiB byte limit and no forwarded upstream destination.
