# Web application helpers

This folder holds shared web helpers for client calls, navigation, skill parsing and document state.

- `client/`: browser API clients, streams and action feedback.
- `knowledge/`: Sources scope, reader navigation, printed evidence and caches.
- `rbac.ts`: page and action access mappings.
- `navChips.ts`: access-aware assistant navigation links.
- `workspaceSearch.ts`: workspace search suggestions.
- `pageName.ts`: path-specific display names.
- `skill.ts`: skill markdown parsing.
- `sectionKinds.ts`: section declarations and input needs.
- `questions.ts`: author input helpers.
- `decisions.ts`: author decision helpers.
- `decisionReply.ts`: numbered decision-reply parsing.
- `decisionRecords.ts`: stored decision records.
- `library/`: retained source retrieval helpers.
- `adapters/`: data conversion helpers.
- `render/`: document rendering helpers.
- `server/`: server-side request support.
- `store.ts`: workspace state.
- `seed.ts`: workspace seed data.

Import through `@/lib`. Use `@/lib/knowledge/client` for new Sources calls and `@/lib/client/backend` for the wider web API.

## Changes

New Knowledge helpers manage source reads, scope and proof.
Navigation now recognizes Knowledge child pages, and assistant navigation chips point to Sources.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
