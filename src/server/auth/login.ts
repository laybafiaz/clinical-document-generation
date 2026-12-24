import { timingSafeEqual } from "node:crypto";
import type { Deps } from "../deps";
import { notifyRoleRequested } from "../notifications/notify";
import { pendingUser } from "../users/accounts";
import type { User } from "../users/store";
import { normalizeEmail } from "../../shared/email";
import { DEMO_ACCOUNTS, isDemoAccount, passwordLoginEnabled } from "./demo";
import { emailFromAssertion, IapError, type IapCode } from "./iap";
import { allowedActions, pagesForSession } from "./rbac";
import { createSession, expiresAt, type Session } from "./session";

export type SignInCode = IapCode | "iap_disabled" | "role_pending" | "account_inactive" | "password_login_disabled" | "invalid_credentials";
export type SignInResult = { ok: true; token: string; session: Session; user: User } | { ok: false; code: SignInCode };

const nowSeconds = (deps: Deps): number => Math.floor(deps.now().getTime() / 1000);

// Why a known identity gets no session, or null when it does.
function refusal(user: User): SignInCode | null {
  if (user.status === "inactive") return "account_inactive";
  if (user.status === "pending" || !user.persona) return "role_pending";
  return null;
}

function open(deps: Deps, user: User): SignInResult {
  const { token, session } = createSession(deps.config, user, nowSeconds(deps));
  return { ok: true, token, session, user };
}

// Exchange a verified IAP assertion for a session. Off outside iap mode so a
// local demo cannot be signed in by a header. A first sign-in is recorded as
// a pending account for the administrators; it opens no session.
export async function signInWithIap(deps: Deps, assertion: string | null | undefined): Promise<SignInResult> {
  if (deps.config.authMode !== "iap") return { ok: false, code: "iap_disabled" };
  let email: string;
  try {
    email = await emailFromAssertion(assertion, { audience: deps.config.iapAudience, keys: deps.iapKeys });
  } catch (error) {
    return { ok: false, code: error instanceof IapError ? error.code : "invalid_token" };
  }
  const user = await deps.users.get(email);
  if (!user) {
    const pending = pendingUser(email);
    await deps.users.append(pending, email);
    await notifyRoleRequested(deps, pending);
    return { ok: false, code: "role_pending" };
  }
  const code = refusal(user);
  return code ? { ok: false, code } : open(deps, user);
}

// E-mail + shared demo password. In iap mode only the demo roster may use it,
// so the demo password can never open a real corporate account.
export async function signInWithPassword(deps: Deps, email: string, password: string): Promise<SignInResult> {
  if (!passwordLoginEnabled(deps.config)) return { ok: false, code: "password_login_disabled" };
  const key = normalizeEmail(email);
  if (deps.config.authMode === "iap" && !isDemoAccount(key)) return { ok: false, code: "invalid_credentials" };
  const expected = Buffer.from(deps.config.demoPassword);
  const given = Buffer.from(password);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, code: "invalid_credentials" };
  await ensureDemoRoster(deps);
  const user = await deps.users.get(key);
  if (!user) return { ok: false, code: "invalid_credentials" };
  const code = refusal(user);
  return code ? { ok: false, code } : open(deps, user);
}

// Writes the demo roster rows that do not exist yet. A role an administrator
// assigned to one of these addresses is kept: existing accounts are never touched.
export async function ensureDemoRoster(deps: Deps): Promise<void> {
  deps.users.invalidate();
  const existing = new Set((await deps.users.list()).map((user) => user.email));
  for (const account of DEMO_ACCOUNTS) {
    if (!existing.has(account.email)) await deps.users.append({ ...account, sub: "" }, "seed");
  }
}

// The body /api/auth/login, /api/auth/iap and /api/auth/me return; the browser
// client reads exactly these snake_case fields today.
export function loginResponse(user: User, session: Session, knowledgeEnabled = true) {
  return {
    user: { email: user.email, name: user.name, persona: user.persona, role: user.role, initials: user.initials },
    allowed_pages: pagesForSession(user.persona, knowledgeEnabled),
    allowed_actions: allowedActions(user.persona),
    default_page: "home",
    expires_at: expiresAt(session),
    csrf: session.csrf,
  };
}
