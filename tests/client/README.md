# Browser client tests

These tests check browser transport, document calls, resume selection and source URLs.

- `transport.test.ts`: parsed web error envelopes.
- `documents-unavailable.test.ts`: document API requests and creation inputs.
- `resume.test.ts`: section selection after an interrupted generation.
- `template-download.test.ts`: the Word download through the skill template, and when the browser builds the file instead.
- `skill-intake-checklist.test.tsx`, `skill-intake-text.test.ts`: the intake checklist beside the Skill Builder chat, its decisions and its wording.
- `skill-file-kind.test.ts`: the call behind the chat file role selector.

From `services/docgen-web`, run `npm test -- tests/client`. Client suites intercept browser fetch replies and construct resume selections, source links and encoded filters.

## Changes

Source URL tests now expect current Sources pages and protected image paths while ignoring retired runs.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
