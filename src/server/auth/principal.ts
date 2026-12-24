import type { Deps } from "../deps";
import type { User } from "../users/store";
import { isDemoAccount } from "./demo";
import { emailFromAssertion, IapError, type IapCode } from "./iap";
import { readCookie, verifySession, type Session } from "./session";

export interface Principal {
  user: User;
  session: Session;
  token: string;
}

export type AuthFailure = {
  ok: false;
  status: 401 | 403;
  code: "not_authenticated" | "session_expired" | "account_inactive" | IapCode;
  message: string;
  // Whether the response should expire the session cookie (a dead session).
  clearCookie: boolean;
};

const fail = (status: 401 | 403, code: AuthFailure["code"], message: string, clearCookie: boolean): AuthFailure => ({ ok: false, status, code, message, clearCookie });

// Who is making this request. The cookie proves the session; the account row
// is re-read so a deactivation or deletion takes effect on the next request;
// in iap mode every request must still carry the front door's assertion for
// the same identity (a demo persona session may sit behind any corporate identity).
export async function principalFromRequest(deps: Deps, request: Request): Promise<{ ok: true; principal: Principal } | AuthFailure> {
  const token = readCookie(request, deps.config.sessionCookieName);
  if (!token) return fail(401, "not_authenticated", "Not signed in.", false);
  const session = verifySession(deps.config, token, Math.floor(deps.now().getTime() / 1000));
  if (!session) return fail(401, "session_expired", "Session expired. Sign in again.", true);

  if (deps.config.authMode === "iap") {
    let frontDoor: string;
    try {
      frontDoor = await emailFromAssertion(request.headers.get("x-goog-iap-jwt-assertion"), { audience: deps.config.iapAudience, keys: deps.iapKeys });
    } catch (error) {
      return fail(401, error instanceof IapError ? error.code : "invalid_token", "Sign in again.", true);
    }
    const demoBehindFrontDoor = deps.config.iapDemoLogin && isDemoAccount(session.email);
    if (frontDoor !== session.email && !demoBehindFrontDoor) return fail(401, "not_authenticated", "Sign in again.", true);
  }

  const user = await deps.users.get(session.email);
  if (!user) return fail(401, "not_authenticated", "Account no longer exists.", true);
  if (user.status !== "active") return fail(403, "account_inactive", "This account is not active.", false);
  return { ok: true, principal: { user, session, token } };
}
