# Source page image routes

The `[docId]/[page]/` route serves the rendered image of a current source page.

GET `/api/knowledge/assets/pages/{docId}/{page}` using `sourcePageUrl`. The server checks that the source is loaded and the page is within its catalog bounds.

## Changes

New page-image routes replace the older Library page-image path.
