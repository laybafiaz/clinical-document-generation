import { HttpError } from "../errors";
import type { SignInCode } from "./login";

const SIGN_IN_ERRORS: Record<SignInCode, { status: 401 | 403; message: string }> = {
  invalid_credentials: { status: 401, message: "Invalid email or password." },
  password_login_disabled: { status: 403, message: "Password sign-in is not available here." },
  account_inactive: { status: 403, message: "This account is not active." },
  role_pending: { status: 403, message: "Your access request is waiting for an administrator to assign a role." },
  iap_disabled: { status: 403, message: "Sign-on is not configured in this environment." },
  sso_not_configured: { status: 403, message: "Sign-on is not configured in this environment." },
  iap_unavailable: { status: 401, message: "Your sign-in session is no longer valid. Please sign in again." },
  invalid_token: { status: 401, message: "Your sign-in session is no longer valid. Please sign in again." },
  profile_incomplete: { status: 401, message: "Your profile has no e-mail address." },
};

export function signInError(code: SignInCode): HttpError {
  const { status, message } = SIGN_IN_ERRORS[code];
  return new HttpError(status, code, message);
}
