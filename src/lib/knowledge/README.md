# Sources browser helpers

These helpers manage Sources scope, reader selection, printed evidence and bounded browser caches.

- `client.ts`: typed Knowledge POST calls and protected image URLs.
- `filters.ts`: source filter parsing and clearing, including explicit document selections.
- `navigation.ts`: source URL selection and links.
- `sections.ts`: complete section/chunk assembly and printed HTML sanitization.
- `citations.ts`: verifies that answer citations identify printed chunks within the chosen scope.
- `proof.ts`: PDF-point proof validation and matching.
- `passage.ts`: printed search-passage selection.
- `table-row.ts`: logical row text across merged cells.
- `prefetch.ts`: cancellable page/index and proof caches.
- `figures.ts`: safe figure reference parsing.
- `tables.ts`: source table labels.
- `labels.ts`: singular count labels and readable review reasons.
- `search-text.ts`: search excerpts and highlights.

Import `knowledgeClient` from `@/lib/knowledge/client` and `sourceDocumentHref` from `@/lib/knowledge/navigation`. Index and image caches retain at most 32 entries, 8 MiB and 180 seconds; proof caches retain 16 entries for 30 seconds. Identity changes revoke cached images and cancel queued work.

## Changes

New helpers implement search contract 2 reader calls, complete count-checked indexes and scoped citation validation.
They add safe printed markup, PDF-word proof and bounded prefetch.

Changes: Index assembly uses four concurrent 100-page windows with response-bound splitting, progressive results and page-window outlines; row citations preserve cell separators.

Page-window reads return the section outline (metadata only) with their chunks, so the reader index needs one read per 100-page window, at most four at a time. Catalog section, chunk and table counts remain mandatory.

Section summaries suppress per-section fallback calls, even when empty; catalog counts still detect incomplete outlines. Printed views combine returned chunks, escape plain text and retain safe figure references. Older replies without summaries retain section discovery.
Section HTML is assembled from chunks only when every printed chunk has HTML; otherwise the reader reads the section and renders its printed HTML.

`knowledgeClient.call("suggestions", {})` reads sample questions for the documents in the library through the signed web route. Optional `doc_ids` narrow upstream; the Ask panel also matches all source ids against its current scope locally.
