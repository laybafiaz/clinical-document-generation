# Sources catalog pages

This route tree provides the Sources catalog, search results and document reader.

- `page.tsx`: guards and renders `SourcesView`.
- `search/`: scoped search results.
- `[docId]/`: the reader for one source document.

Open `/knowledge/sources`. Filters and chosen source IDs live in the query string; active signed-in users may read the catalog.

## Changes

New Sources catalog and search pages replace the older source browsing entry points.
