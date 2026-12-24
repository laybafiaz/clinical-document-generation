# Published skill catalog routes

These signed routes list published skills and read one library entry. They use the existing skill-library service.

`route.ts` handles GET `/api/library/skills` with optional `q`; `[skillId]/route.ts` handles GET `/api/library/skills/{skillId}`. Both enforce access through `@/server/library/catalogue`.

## Changes

Adds this guide and reformats the list and entry handlers; skill catalog behavior is unchanged.
