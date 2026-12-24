# Source search page

This page renders source search results for an active signed-in reader.

`page.tsx` checks `knowledge` access and renders `SearchResults` inside Suspense. Open `/knowledge/sources/search` with the search and scope query values used by Sources.

## Changes

New search page groups returned passages by document and keeps the Sources scope in the URL.
