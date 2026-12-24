# Source document page

This dynamic page opens one source document in the Sources reader.

`page.tsx` checks `knowledge` access, awaits the `docId` parameter and renders `SourceDocument` inside Suspense. Open `/knowledge/sources/{docId}`; query values select a page, section, chunk, table or printed passage.

## Changes

Adds the guarded document page and passes the source ID to the new reader.
