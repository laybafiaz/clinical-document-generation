# Published skill entry route

`route.ts` reads one published skill entry for a signed-in caller.

GET `/api/library/skills/{skillId}` calls `libraryEntryFor` from `@/server/library/catalogue`. The service decides whether that entry is visible to the user.

## Changes

The handler is reformatted in this package; its existing lookup and access behavior are retained.
