# Protected source image routes

This route tree serves source page and figure image bytes through the signed web session.

`pages/` contains document/page routes; `figures/` contains document/filename routes. Build URLs with `sourcePageUrl` and `sourceFigureUrl` from `@/lib/knowledge/client`.

## Changes

Image requests check the loaded document before a confined service asset lookup and limit each image to 8 MiB. Both routes forward `If-None-Match` and return bodyless 304 replies with the upstream ETag and private one-hour cache header.
