# Rendered source page route

`route.ts` serves one page image from a loaded source after checking its page bounds.

GET `/api/knowledge/assets/pages/{docId}/{page}` through `sourcePageUrl`. `fetchPage` validates PNG, JPEG or GIF bytes and preserves the ETag and returns `Cache-Control: private, max-age=3600`.

## Changes

Adds the signed page proxy with an 8 MiB byte limit; it fetches only the server-built service path.
