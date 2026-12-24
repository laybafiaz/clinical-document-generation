# Next.js pages and API routes

The App Router defines docgen-web pages, server route handlers and global styling.

- `layout.tsx`: root metadata, fonts and `AuthGate`.
- `globals.css`: application tokens and layout styles.
- `(app)/`: workspace pages and shell.
- `api/`: web API handlers.
- `login/`: sign-in page.
- `signed-out/`: sign-out page.
- `not-allowed/`: rendered page refusal target with HTTP 403.
- `forbidden.tsx`: shared refusal UI for server page guards.
- `docs/`: signed-in API documentation page.
- `favicon.ico`: browser favicon.
- `apple-icon.png`: Apple application icon.
- `icon.svg`: application icon.

Use page URLs under the web origin or `/api/` for route handlers. Run `npm run dev` from `services/docgen-web` to serve them locally.

## Changes

Adds Knowledge pages and API handlers.
Global styles now support the Sources reader, page proof, table Review and shared overlays.

Changes: Added the shared forbidden view and not-allowed route; catalog headers and desktop search widths resist wrapping.

The Sources intake column reserves space for its badge, status text and table padding at narrower desktop widths.

The application styles include token-based sample-question cards used by the empty source Ask panel and source AI dock.

Source content now uses contract 2. Live `/api/library`, `/api/library/search`, `/api/library/skills` and `/api/library/skills/[skillId]` facades remain. `/library` and `/playground` redirect to `/knowledge/sources`; `/playground/:docId` redirects to `/knowledge/sources/:docId`.
