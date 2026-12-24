# Shared web API schemas

This folder defines browser API request/reply schemas and the route registry used to generate the web API description.

- `routes.ts`: HTTP methods, paths, permissions and request/response definitions.
- `auth.ts`: session request/reply schemas.
- `users.ts`: user request/reply schemas.
- `common.ts`: web error envelopes.
- `skills.ts`: skill request/reply schemas.
- `sessions.ts`: skill-session schemas.
- `chat.ts`: chat request/reply schemas.
- `home.ts`: landing-page schemas.
- `notifications.ts`: notification schemas.
- `models.ts`: model choices.
- `plan.ts`: document-agent plan schemas.
- `agentActivity.ts`: safe agent progress payloads.

Import a schema from `@/shared/api/{module}`. Run `npm run openapi` to regenerate `public/openapi.json` or `npm run openapi:check` to check freshness.

## Changes

`routes.ts` now registers Knowledge tools, protected source images and the active DocGen/Skill Studio library facades.

The signed Knowledge suggestions route is part of the generated web API catalog, with bounded request and response schemas.

`benchmarks.ts` defines dashboard scalars, filters and the configured/unavailable response states. The route registry includes administrator dashboard and artifact endpoints.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
