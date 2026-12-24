# Sources reader components

These components render the Sources catalog, grouped search results and a source document beside its page image.

- `SourcesView.tsx`: catalog filters and source selection.
- `SearchResults.tsx`: scoped passage search grouped by source, with searchable document multi-selection.
- `SourceDocument.tsx`: progressive loading from the selected page window through complete index assembly.
- `SourceDocumentWorkspace.tsx`: reader tabs, document find and URL selection.
- `SectionTree.tsx`: section navigation.
- `RenderedSection.tsx`: sanitized printed markup.
- `ChunkList.tsx`: chunk list paged in groups of 50.
- `TablesList.tsx`: table list paged in groups of 50.
- `PageCanvas.tsx`: page image and PDF-word proof.
- `PagePager.tsx`: page selection and validated jump input.
- `FigureImage.tsx`: protected figure preview and full-size modal.
- `ViewerSplit.tsx`: resizable page and content panes.

Use `SourcesView`, `SearchResults` and `SourceDocument` from the `/knowledge/sources` pages under `KnowledgeProvider`. Reader selection is carried in the URL; page and figure requests use protected web routes.

## Changes

New reader loads the selected page before completing ordered source indexes.
Adds printed HTML, merged-cell tables, passage proof, safe figure previews and chunk/table feedback.

The Documents filter writes the `docs` URL scope, preserves an explicitly empty selection and can filter long catalogs by typing. Clear filters removes document selection along with the other source facets.

Changes: Fixed printed section numbers, partial-index loading, pipe-separated row passages, catalog wrapping and singular counts.

Rendered sections use the loaded chunks in section order, preserving printed headings and paragraphs. A section-path read supplies content only when the selected section has no loaded chunks or HTML. Intake labels describe unreadable pages in plain language.
