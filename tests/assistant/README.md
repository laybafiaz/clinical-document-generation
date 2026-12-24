# Platform assistant tests

These tests check assistant prompts, reply fallback and access-aware navigation chips.

`chat.test.ts` checks prompt context, history, model settings and fallback replies; `navChips.test.ts` checks visible navigation targets.

From `services/docgen-web`, run `npm test -- tests/assistant`. These suites supply prompt history, fake model replies and access grants to exercise fallback text and navigation chips.

## Changes

Assistant prompt expectations now include the Knowledge menu and scoped page access.
Navigation-chip expectations point Library and Knowledge references to Sources.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
