# Document server modules

These modules store documents and units, apply author actions and retrieve evidence for document work.

- `store.ts`: versioned document records.
- `units.ts`: versioned unit records.
- `ids.ts`: document identities.
- `agentGeneration.ts`: generation runs and stored unit results.
- `evidence.ts`: chosen-source search and exact reads.
- `citations.ts`: new citation validation.
- `sources.ts`: selected-source validation.
- `answers.ts`: stored author answers.
- `answerRoutes.ts`: author-answer route helpers.
- `decisions.ts`: author decision helpers.
- `files.ts`: document uploads.
- `download.ts`: download recording.
- `sharing.ts`: document access sharing.
- `canvasSkill.ts`: stored skill conversion for the document canvas.

API routes call these modules through `@/server/documents`. `documentEvidence` searches at most 20 chosen Sources and returns up to five exact-read excerpts; `citationProblem` validates new citations before saving a unit.

## Changes

Evidence now uses search contract 2.1 catalog, scoped search and exact chunk reads, excluding figure descriptions.
New citations are limited to the document’s chosen Sources; saved history is not rewritten.
