# Web API routes

These Next.js route handlers serve docgen-web’s signed browser API. Handlers use server modules for authentication, data access and service calls.

- `knowledge/`: search contract 2.1 operations and protected images.
- `library/`: skill catalog and compatibility source routes.
- `documents/`: document data and author workflows.
- `units/`: document section operations.
- `skills/`: skill authoring and review.
- `skill-sessions/`: skill authoring and test sessions.
- `studio/`: studio routes.
- `auth/`: identity, sessions and access.
- `users/`: user records and administration.
- `admin/`: administration.
- `assistant/`: platform assistant replies.
- `models/`: model choices.
- `home/`: workspace landing payloads.
- `notifications/`: notification handling.
- `telemetry/`: activity telemetry.
- `health/`: service health.

Call `/api/{route}` through the browser clients. The route registry in `@/shared/api/routes` feeds `/openapi.json`; validate it with `npm run openapi:check` from `services/docgen-web`.

## Changes

New Knowledge handlers call docgen-search through a typed service client.
Unit Ground finds evidence through scoped search and exact chunk reads from the document's chosen Sources.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
