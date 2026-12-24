# Document editing interface tests

These tests check document chat, saved drafts, evidence choices and the read-only skill view.

- `unit-chat-routes.test.ts`: draft writes, saved actions and citation refusals.
- `document-chat.test.tsx`: chat states, selected evidence and draft actions.
- `skill-tab.test.tsx`: read-only skill display inside a document.

From `services/docgen-web`, run `npm test -- tests/docgen`. Mounted editing tests build draft units, evidence selections and skill records; route suites inject source tool replies and memory persistence.

## Changes

Unit chat tests now inject native Sources replies and reject new citations to unchosen bundled assets.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
