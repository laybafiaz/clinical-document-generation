# Document unit API routes

This route tree serves operations on a document unit selected by its ID.

`[unitId]/` contains section actions, expansion and Ground. POST `/api/units/{unitId}/ground` retrieves evidence; `/action` saves an accepted change.

## Changes

Ground now retrieves evidence through docgen-search using the document’s chosen Sources.
