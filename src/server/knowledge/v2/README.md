# Search contract 2 server integration

These modules authorize source access and call docgen-search through search contract 2. They validate service replies and keep service credentials on the server.

- `client.ts`: typed tool calls, ID tokens, deadlines and response bounds.
- `access.ts`: source access checks.
- `page-access.ts`: Knowledge server page guards.
- `assets.ts`: one loaded-document lookup and confined assets with private ETag caching.
- `service.ts`: contract compatibility, complete reads and review helpers.

Use `deps.searchV2.call(tool, input)` from server handlers. `SearchV2Client` takes a configured service origin and canonical audience; HTTPS requests use runtime identity, and loopback HTTP requests omit tokens. `loadSourceDetail` assembles count-checked indexes.

## Changes

New integration supports all eleven tools, protected page/figure images and canonical review history.

The suggestions tool uses the same signed Knowledge access boundary and validated upstream client as other tools. Sample question data resides beside knowledge data in `suggestions/questions.json` and is never bundled into the web application.

Changed: compatibility adapters are removed. Native routes and live library facades use this client; direct source-store injection is gone.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
