# RBAC design: personas, pages, actions

Implements DF-90 ("Access and Permissions using RBAC for Personas"). This is the durable design record for the four-persona access model.

## 1. The four personas

A user belongs to exactly one persona at a time (`src/server/auth/rbac.ts`):

| Persona id | Display role | Canonical home |
|---|---|---|
| `document-creator` | Document Author | `/` (home) |
| `skills-creator` | Skill Creator | `/` (home) |
| `business-admin` | Business Administrator | `/` (home) |
| `administrator` | System Administrator | `/` (home) |

Older ids seen in stored rows or group maps resolve to these four via `canonicalPersona()`: `skill-creator`→`skills-creator`, `document-author`→`document-creator`, `system-admin`/`system-administrator`→`administrator`, `business-administrator`→`business-admin`.

A persona is never a list — `UpdateUserRequest.persona` replaces it outright (`users/service.ts`'s `updateUser`), it never adds to an existing one.

## 2. Base persona × page/action grants

Source of truth: `src/server/auth/rbac.ts`'s `PAGES` and `ACTIONS` maps, enforced via `canPage()`/`canDo()` at every call site below.

| Page / Action | Document Author | Skill Creator | Business Administrator | System Administrator |
|---|---|---|---|---|
| `home` | Yes | Yes | Yes | Yes |
| `documents`, `document`, `document-new` | Yes | No | View only (`documents`/`document`, not `document-new`) | No |
| `skills`, `skill`, `knowledge`, `playground` | Yes | Yes | Yes | No |
| `docgen.create` / `.generate` / `.approve` / `.export` / `.regenerate` | Yes | No | No | No |
| `skill.create` / `.edit` / `.eval` | No | Yes | No | No |
| `skill.publish` (approve / reject / archive) | No | No | Yes | No |
| `user.manage` (create account, assign/change role, activate/deactivate) | No | No | No | Yes |

Enforcement call sites: `server/knowledge/access.ts`, `server/library/catalogue.ts`, `server/skill-sessions/api.ts`, `server/skills/access.ts`, `server/skills/service.ts`, `server/http.ts` (the `permission:` option on declarative routes), and `app/api/users/**/route.ts`.

Test coverage: `tests/auth/rbac.test.ts` ("keeps the landing-page destinations and actions of each persona") asserts every cell of this table via `allowedPages()`/`allowedActions()`/`canDo()`/`canPage()`.

## 3. Task-assignment overrides

The ticket's own example — "an action is made available to a persona through the assignment of a task, example complete MVP Review" — is a real, already-built mechanism, layered on top of (not inside) the base table above. It lives in `server/skills/access.ts` and `server/skills/lifecycle.ts`, not in `rbac.ts`:

| Situation | Who | What it grants, beyond their base persona |
|---|---|---|
| **SME tester** — added to a skill's `testers` list (`assignTesters()` in `lifecycle.ts`) | Any active user, any persona, chosen by the skill's own creator | Can view that one skill (even in draft/MVP-review) and submit test feedback/a verdict on it, via `isTester()` (`lifecycle.ts`) and the `smeOnly()` detail-filtering path (`access.ts`) |
| **Reviewer** — a Business Administrator opening a skill they don't own and aren't a tester on | `business-admin` (already their base persona; this scopes *what they see*, not *whether* they can see it) | Sees a restricted detail view — only the submitted test document's text, not full drafting detail (`reviewerOnly()`, `toDetail()` in `access.ts`) |
| **Skill owner** | Whoever's `email` matches `skill.owner` | Can edit/resubmit/restore that specific skill even where `skill.create`/`skill.edit` would otherwise only cover "a skill you own" in the abstract — ownership is what `requireOwner()` actually checks, alongside the base `skill.create` grant |

`canViewSkill()` (`access.ts`) is the single entry point combining the base table with these overrides:
```ts
export function canViewSkill(skill: SkillRecord, viewer: Viewer): boolean {
  if (viewer.persona === "business-admin") return true;      // base grant: any skill
  if (samePrincipal(skill.owner, viewer.email)) return true;  // task: ownership
  if (isTester(skill, viewer.email)) return true;             // task: assigned tester
  return skill.status === "published" && canPage(viewer.persona, "skill"); // base grant: published only
}
```

Test coverage: `tests/skills/access.test.ts` — includes the negative case proving a persona-sharing non-owner/non-tester gets nothing extra (added alongside this document; see §5).

## 4. Account lifecycle

`server/users/service.ts`, `server/auth/login.ts`, `server/notifications/notify.ts`:

- A first corporate sign-in with no existing account is recorded `pending` (no persona, no session) rather than refused.
- Only `administrator` (`user.manage`) can create an account, assign/change a role, or activate/deactivate one.
- Nobody — including an administrator — can change their own role (`self_role_change`) or deactivate their own account (`self_deactivate`).
- An account cannot be activated without a role (`role_required`).
- All active administrators are notified when someone is waiting for a role (`notifyRoleRequested`); the affected user is notified when their role is first set or later changed (`notifyRoleSet`).

Test coverage: `tests/api/users.test.ts` asserts `self_role_change`, `self_deactivate`, and `role_required`; `tests/auth/login.test.ts` and `tests/auth/gate.test.ts` cover the pending-user sign-in path.

## 5. The hierarchy: governance ordering, not permission inheritance

DF-90 states personas follow a hierarchy — Document Author (lowest) → Skill Creator → Business Administrator → System Administrator (highest) — "for ease of understanding when requesting and administering roles." Two readings were possible:

- **Governance ordering**: the hierarchy describes seniority for role request/approval purposes only. A higher persona is not thereby granted a lower persona's actions.
- **Literal permission inheritance**: each higher persona should functionally be able to do everything every persona below it can.

**Decided: governance ordering.** This matches the implementation exactly as it already stood — `canViewSkill()` deliberately does not give `administrator` any skill-authoring or publishing power; the code's own longstanding comment says so: *"Administrators manage accounts, not skills: they see one only as an assigned tester."* No behavior change was made. This was a judgment call by the ticket's assignee in the absence of a reply from the reporter on the question posted to DF-90; if that reading turns out to be wrong, it is a deliberate, trackable behavior change to make later — not a silent reversal.

## 6. Where to make changes

- Base persona grants: `src/server/auth/rbac.ts`'s `PAGES`/`ACTIONS` — update the maps, then update `tests/auth/rbac.test.ts`'s table-shaped assertions to match.
- Task-assignment overrides: `src/server/skills/access.ts` (`canViewSkill`, `smeOnly`, `reviewerOnly`, `requireOwner`) and `src/server/skills/lifecycle.ts` (`isTester`, `assignTesters`) — update alongside `tests/skills/access.test.ts`.
- Account lifecycle guards: `src/server/users/service.ts` — update alongside `tests/api/users.test.ts`.
- No infrastructure changes are involved in any of the above: IAP gates *who can reach the app at all*; this document governs *what a signed-in persona can do once inside*.

## 7. Validation plan

A compliance-tracked access-control story (the compliance requirement) needs more than "tests are green" — two layers, automated and human, neither of which substitutes for the other.

### 7.1 Automated (runs on every PR touching this area)

| Check | What it validates | Where |
|---|---|---|
| `npx vitest run` | Every table cell in §2–§4 has a passing assertion (`tests/auth/rbac.test.ts`, `tests/skills/access.test.ts`, `tests/api/users.test.ts`) | CI web app checks |
| `npx tsc --noEmit` | No type errors introduced | same job |
| `npm run lint` | Style/correctness lint rules | same job |
| `npm run build` | The app actually compiles with the change (catches e.g. a persona id typo that breaks a route) | same job |
| SonarQube Code Analysis / Scan | No new code smells, security hotspots, or quality-gate regressions | CI static analysis |
| Secret / credentials scan | No secrets committed | CI |

None of these can validate a **business-rules** question like "is Business Administrator really supposed to see every skill, published or not" — that's a human judgment call, not a lint rule. They only confirm the code does what the tests say it does.

### 7.2 Human validation — required before merge

1. **Code review**: a second reviewer reads the diff and confirms (a) the `access.ts` comment change is genuinely comment-only — no behavior change — and (b) the new test in `access.test.ts` actually asserts what its description claims (i.e., re-derive the expected `true`/`false` from the table in §2–§3 independently, don't just trust the assertion).
2. **Compliance sign-off on the hierarchy interpretation (§5)**: the single open item that isn't code-checkable at all. The compliance reviewer who reported DF-90 needs to confirm "governance ordering" is the correct reading of the compliance requirement's intent before this is truly done — it was decided by the assignee in his absence, posted to the ticket, and flagged as reversible if he disagrees. **This is the one validation step still outstanding as of this PR.**

### 7.3 Human validation — recommended after deploy (UAT against the running app)

Unit tests exercise `rbac.ts`/`access.ts` in isolation; they do not prove the real app, behind real IAP, actually renders the right nav items and blocks the right buttons for a real signed-in user of each persona. Since this PR changes no behavior, this is a **confirm-the-documentation-matches-reality** pass, not a regression hunt — but for a the compliance requirement-tracked story it's worth doing at least once and recording who did it:

| Persona (test account) | Checklist |
|---|---|
| Document Author | Can reach Documents, create a new document, cannot see Skill Studio's create/edit controls, cannot reach the admin user-management screen. |
| Skill Creator | Can create/edit *their own* skills, cannot see another user's draft they're not a tester on, cannot approve/reject/archive a submitted skill, cannot reach user management. |
| Business Administrator | Can view any skill regardless of status, sees the restricted "reviewer" detail view on a skill they don't own, can approve/reject/archive, cannot create a skill or a document, cannot reach user management. |
| System Administrator | Sees pending users and can assign a role, cannot change their own role, cannot deactivate themselves, cannot create or publish a skill, cannot author a document. |
| SME tester (any persona, assigned to one skill) | Sees that one skill's test material only, can submit a verdict, sees no other drafts. |

Whoever runs this (QA, the compliance reviewer, or the assignee) should record the date and outcome back on DF-90 or in this document's history — the same way the hierarchy decision in §5 is recorded, so the compliance trail shows a human actually exercised the real app, not just that `vitest` passed.
