"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SiteFooter } from "@/components/SiteFooter";
import { useAuth } from "@/contexts/AuthContext";
import {
  BackendError,
  backend,
  browserAuthUrl,
  type AuthConfig,
} from "@/lib/client/backend";
import { pathForDefaultPage } from "@/lib/rbac";
import type { Session } from "@/contexts/AuthContext";
import styles from "./login.module.css";

const LOGIN_ERROR_COPY: Record<string, string> = {
  account_inactive:
    "Your account is not active, so sign-in was declined. Contact the DocGen administrator to reactivate it.",
  session_expired: "Your session timed out. Sign in again to continue.",
  no_role_assigned:
    "Your account does not have a role assigned. Please contact your administrator for access configuration.",
  not_authorized:
    "Access Denied. You are not authorized to access DocGen 2.0. Please contact your administrator if you believe this is an error.",
  iap_unavailable:
    "Sign-in is currently unavailable. Please try again later or contact support if the issue persists.",
  invalid_token:
    "Your sign-in session is no longer valid. Please sign in again.",
  profile_incomplete:
    "Unable to complete sign-in because required account information is missing. Please contact support.",
  sso_failed: "Sign-on could not be completed. Please try again.",
  sso_not_configured:
    "Sign-on is not configured in this environment. Use your email and password.",
  password_login_disabled: "Password sign-in is turned off here.",
  invalid_credentials: "Invalid email or password.",
  not_authenticated: "Please sign in to continue.",
};

const DEMO_DOMAIN = "example.com";

/** "jordan.lee" and "jordan.lee@" both mean jordan.lee@example.com; a full address is kept as typed. */
function completeEmail(value: string): string {
  const address = value.trim().toLowerCase();
  if (!address) return "";
  if (address.endsWith("@")) return `${address}${DEMO_DOMAIN}`;
  return address.includes("@") ? address : `${address}@${DEMO_DOMAIN}`;
}

function copyForError(code: string | null, fallback: string): string {
  if (code && LOGIN_ERROR_COPY[code]) return LOGIN_ERROR_COPY[code];
  return fallback;
}

function signInErrorMessage(err: unknown): string {
  if (err instanceof BackendError) {
    if (err.code && LOGIN_ERROR_COPY[err.code]) {
      return LOGIN_ERROR_COPY[err.code];
    }
    return err.status === 401
      ? err.message
      : `${err.message} (DocGen API returned ${err.status}).`;
  }
  return "Can't reach the sign-in service. Check your connection and try again.";
}

function EyeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.9 4.24A10.1 10.1 0 0 1 12 4c6.5 0 10 7 10 7a18.2 18.2 0 0 1-2.16 3.19" />
      <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.39-1.61" />
      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

// Every sign-in opens home, never the page this browser (or its previous user) was last on.
function destinationFor(active: Session): string {
  return pathForDefaultPage(active.defaultPage);
}

function IapAlternative({
  onContinue,
  busy,
}: {
  onContinue: () => void;
  busy: boolean;
}) {
  return (
    <>
      <div className={styles.or} role="separator">
        or
      </div>
      <button
        type="button"
        className={styles.secondary}
        onClick={onContinue}
        disabled={busy}
      >
        {busy ? "Signing You In…" : "Continue"}
      </button>
    </>
  );
}

function LoginForm() {
  const { session, loading, signIn, signInWithIap } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackError = searchParams.get("error");

  const [config, setConfig] = useState<AuthConfig | null | undefined>(
    undefined
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(() =>
    callbackError
      ? copyForError(callbackError, "Sign-in could not be completed.")
      : null
  );
  const [busy, setBusy] = useState(false);
  const [awaitingRole, setAwaitingRole] = useState(callbackError === "role_pending");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [autofillLocked, setAutofillLocked] = useState(true);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loading || session) return;
    const field = passwordRef.current;
    if (!field) return;
    field.value = "";
    setPassword("");
  }, [loading, session]);

  useEffect(() => {
    let active = true;
    backend
      .authConfig()
      .then((cfg) => {
        if (active) setConfig(cfg);
      })
      .catch(() => {
        if (active) setConfig(null);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loading || !session) return;
    router.replace(destinationFor(session));
  }, [session, loading, router]);

  // Session check finishes before any of the form is shown. A signed-in
  // visitor stays on this blank state until the effect above opens their
  // landing page, so the login form never flashes.
  if (loading || session) {
    return (
      <div className={styles.gate} aria-busy="true">
        <div
          className={styles.spinner}
          role="status"
          aria-label="Checking session"
        />
      </div>
    );
  }

  function handlePing() {
    setError(null);
    setRedirecting(true);
    window.location.assign(
      browserAuthUrl(config?.login_url || "/api/auth/login", null)
    );
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = completeEmail(email);
    if (address !== email) setEmail(address);
    if (!address) {
      setError("Enter your email address.");
      return;
    }
    if (!password.trim()) {
      setError("Enter your password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const active = await signIn(address, password);
      router.replace(destinationFor(active));
    } catch (err) {
      if (err instanceof BackendError && err.code === "role_pending") setAwaitingRole(true);
      else setError(signInErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (config === undefined) {
    return (
      <div className={styles.gate} aria-busy="true">
        <div className={styles.spinner} role="status" aria-label="Loading sign-in" />
      </div>
    );
  }

  // Only after /auth/config has loaded. Undefined config must not flash the
  // password form while IAP mode is still unknown.
  const showLocal = config?.mode === "dev" || Boolean(config?.password_login);
  const showPing = config?.mode === "ping";
  const showIap = config?.mode === "iap";

  function handleIap() {
    setError(null);
    setRedirecting(true);
    window.location.assign("/");
  }

  // Beside the password form the proxy does not sign IAP users in on its
  // own (they may want a demo persona), so the button exchanges the token.
  async function handleIapExchange() {
    setError(null);
    setRedirecting(true);
    try {
      const active = await signInWithIap();
      router.replace(destinationFor(active));
    } catch (err) {
      if (err instanceof BackendError && err.code === "role_pending") setAwaitingRole(true);
      else setError(signInErrorMessage(err));
      setRedirecting(false);
    }
  }

  if (awaitingRole) {
    return (
      <div className={styles.gate}>
        <div className={styles.sheet}>
          <span className={styles.logo}>DocGen</span>
          <h1 className={styles.heading}>Welcome to DocGen</h1>
          <p className={styles.welcome}>
            You are signed in, but you do not have a role on this platform yet.
          </p>
          <p className={styles.welcome}>
            Your request has been recorded. An administrator will assign your role, and you will have access the next
            time you sign in.
          </p>
          <div className={styles.welcomeActions}>
            <button
              type="button"
              className={styles.primary}
              disabled={redirecting}
              onClick={showIap && showLocal ? handleIapExchange : handleIap}
            >
              {redirecting ? "Checking…" : "Check Again"}
            </button>
            {showLocal && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => {
                  setAwaitingRole(false);
                  setError(null);
                }}
              >
                Back to Sign-In
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.gate}>
      <div className={styles.sheet}>
        <span className={styles.logo}>DocGen</span>

        <h1 className={styles.heading}>Log in</h1>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {showLocal ? (
          <>
            <form onSubmit={handleSubmit} className={styles.form} noValidate>
              <div className={styles.field}>
                <label htmlFor="email" className="sr-only">
                  Email
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="off"
                  spellCheck={false}
                  required
                  className={styles.input}
                  placeholder="Email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  onBlur={() => setEmail((current) => completeEmail(current))}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="password" className="sr-only">
                  Password
                </label>
                <input
                  ref={passwordRef}
                  id="password"
                  name="workspace-pass"
                  type={passwordVisible || !password ? "text" : "password"}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  readOnly={autofillLocked}
                  className={styles.input}
                  placeholder="Password"
                  value={password}
                  onMouseDown={() => setAutofillLocked(false)}
                  onFocus={() => setAutofillLocked(false)}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className={styles.reveal}
                  aria-label={passwordVisible ? "Hide password" : "Show password"}
                  aria-pressed={passwordVisible}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setPasswordVisible((visible) => !visible)}
                >
                  {passwordVisible ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>

              <button type="submit" className={styles.primary} disabled={busy}>
                {busy ? (
                  <>
                    <span className={styles.spinner} aria-hidden="true" />
                    Logging In…
                  </>
                ) : (
                  "Log In"
                )}
              </button>
            </form>
            {config?.demo_accounts?.length ? (
              <div className={styles.demo}>
                <p className={styles.demoTitle}>
                  Demo accounts · password <code>demo</code>
                </p>
                <div className={styles.demoList}>
                  {config.demo_accounts.map((account) => (
                    <button
                      key={account.email}
                      type="button"
                      className={styles.demoAccount}
                      onClick={() => {
                        setEmail(account.email);
                        setPassword("demo");
                        setAutofillLocked(false);
                        setError(null);
                      }}
                    >
                      <span className={styles.demoName}>{account.name}</span>
                      <span className={styles.demoRole}>{account.role}</span>
                    </button>
                  ))}
                </div>
                {config.ai_mode === "demo" && (
                  <p className={styles.hint}>Demo mode: AI replies are simulated offline. Set GEMINI_API_KEY to use a real model.</p>
                )}
              </div>
            ) : null}
            {showPing && (
              <>
                <div className={styles.or} role="separator">
                  or
                </div>
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={handlePing}
                  disabled={redirecting}
                >
                  {redirecting ? "Taking You to Sign-On…" : "Continue"}
                </button>
              </>
            )}
            {showIap && (
              <IapAlternative onContinue={handleIapExchange} busy={redirecting} />
            )}
          </>
        ) : showPing ? (
          <button
            type="button"
            className={styles.primary}
            onClick={handlePing}
            disabled={redirecting}
          >
            {redirecting ? "Taking You to Sign-On…" : "Continue"}
          </button>
        ) : (
          <>
            <p className={styles.hint}>
              This site signs you in with your account. No password is asked here.
            </p>
            {showIap && (
              <button
                type="button"
                className={styles.primary}
                onClick={handleIap}
                disabled={redirecting}
              >
                {redirecting ? "Signing You In…" : "Continue"}
              </button>
            )}
          </>
        )}

        <p className={styles.legal}>
          By logging in to DocGen, you agree to use this workspace only for its intended purpose.
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className={styles.page}>
      <Suspense
        fallback={
          <div className={styles.gate}>
            <div className={styles.sheet}>
              <p className={styles.muted}>Loading sign-in…</p>
            </div>
          </div>
        }
      >
        <LoginForm />
      </Suspense>
      <SiteFooter />
    </div>
  );
}
