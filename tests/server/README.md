# Server configuration and handler tests

These suites check startup validation, HTTP wrappers, deadlines and bounded body reads.

- `config.test.ts`: environment parsing and configuration refusals.
- `http.test.ts`: signed handlers, same-origin checks and error envelopes.
- `limits.test.ts`: deadlines and bounded byte consumption.
- `instrumentation.test.ts`: startup validation before serving traffic.

From `services/docgen-web`, run `npm test -- tests/server`. Handler suites use memory dependencies, bounded streams and controlled deadlines; configuration tests construct environment settings directly.

## Changes

Configuration tests now accept retired bucket settings as optional and validate service origins and canonical traffic-tag audiences.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
