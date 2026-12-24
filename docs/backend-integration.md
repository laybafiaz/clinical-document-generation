# Permissions and route access

`allowed_pages` and `allowed_actions` come with the session (`src/server/auth/`)
and drive nav visibility, route guards, and button affordances:

- `src/lib/rbac.ts` maps our routes onto page keys: `home`→`home`,
  `/docgen`→`documents` (closed, see `src/lib/features.ts`), `/skills`→`skills`,
  `/library`→`knowledge`.
- `useAuth().canAccess(area)` reads `allowed_pages`; `useAuth().can(action)`
  reads `allowed_actions` (e.g. `skill.create`, `skill.publish`, `docgen.create`).
- After sign-in the user lands on `default_page`.
