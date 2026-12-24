# Web server modules

These server modules enforce access, manage application data and call docgen-search, docgen-agents and model services.

- `config.ts`: startup environment settings.
- `startup.ts`: startup configuration validation.
- `deps.ts`: application dependency construction.
- `http.ts`: signed HTTP handler wrapper.
- `errors.ts`: error messages.
- `limits.ts`: deadlines and bounded body reads.
- `locks.ts`: per-item operation serialization.
- `auth/`: identity, sessions and access.
- `users/`: user records and administration.
- `knowledge/`: source access and typed search service integration.
- `agents/`: document-agent requests and streams.
- `documents/`: document data and author workflows.
- `skills/`: skill authoring and review.
- `skill-sessions/`: skill authoring and test sessions.
- `library/`: published skill catalog and retained source support.
- `assistant/`: platform assistant replies.
- `genai/`: model clients.
- `data/`: database and object storage.
- `home/`: workspace landing payloads.
- `notifications/`: notification handling.

API handlers obtain `getDeps()` from `@/server/deps`. Configure `DOCGEN_WEB_TOOL_SERVICE` for docgen-search; HTTPS traffic-tag origins also require the canonical `DOCGEN_WEB_TOOL_AUDIENCE`.

## Changes

Production dependencies construct `SearchV2Client`; there is no direct knowledge store.
Authentication and document evidence paths now enforce the Knowledge page and chosen-source boundaries.

Benchmark dependencies now use a separate read-only BigQuery client and private artifact reader. They do not read the knowledge dataset.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
