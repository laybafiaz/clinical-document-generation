# Application workspace pages

This route group places signed-in workspace pages inside the common navigation, topbar and assistant shell.

- `layout.tsx`: workspace shell and shared providers.
- `page.tsx`: workspace home page.
- `loading.tsx`: workspace loading state.
- `skills/`: skill authoring and review.
- `docgen/`: document workspace.
- `knowledge/`: Sources, Standards and Quality pages.
- `admin/`: administration.
- `notifications/`: notification handling.

Open `/` after sign-in or use the workspace navigation. The `(app)` group name is omitted from URLs.

## Changes

`layout.tsx` now wraps the shell in `KnowledgeProvider` and Suspense.
New `/knowledge` pages use the same navigation and assistant dock.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
