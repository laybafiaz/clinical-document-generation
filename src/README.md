# Web application source

This is the Next.js application source for docgen-web, including browser screens, server handlers and shared schemas.

- `app/`: pages, layouts, styles and API handlers.
- `components/`: browser interface components.
- `contexts/`: React state providers.
- `lib/`: client transport, navigation and source-reading helpers.
- `server/`: authentication, service clients and application data access.
- `shared/`: types and runtime schemas used by browser and server.
- `data/`: bundled skills and source data.
- `proxy.ts`: request gate before protected pages and APIs.
- `instrumentation.ts`: startup configuration validation.

Run `npm run dev` from `services/docgen-web` and open `http://localhost:3001`. The `@/` import alias resolves to this folder.

## Changes

Adds the Knowledge menu and Sources reader with search contract 2.1 calls.
The request gate, service dependencies and shared API schemas now support guarded Knowledge pages and protected images.

Changes: Page refusals now rewrite to a rendered access view with HTTP 403 while API errors remain JSON.

Source content now uses contract 2; direct-store access and compatibility handlers are removed. Live `/api/library`, `/api/library/search` and skills facades remain; source requests use the service client. Use [the web README](../README.md) for install and checks.
