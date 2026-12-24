# Document unit operations

This unit-ID segment groups section expansion, saved actions and read-only evidence retrieval.

- `action/`: validates and saves section actions.
- `expand/`: expands a section through the document workflow.
- `ground/`: finds evidence for the unit without saving it.

Call `/api/units/{unitId}/{operation}` through the document client. Ground requires `docgen.generate` and document read access.

## Changes

The Ground handler now validates same-origin requests and searches only readable chosen Sources.
