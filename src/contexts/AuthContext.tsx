"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  BackendError,
  UNAUTHENTICATED_EVENT,
  backend,
  browserAuthUrl,
  type BackendUser,
  type LoginResponse,
} from "@/lib/client/backend";
import { canAccessWith, type NavArea } from "@/lib/rbac";

// Session state comes from the web app's own /api/auth routes. The token
// itself lives in the httpOnly `docforge_session` cookie, so there is nothing to
// persist client-side - `GET /auth/me` is what restores a session on reload.
export interface Session {
  user: BackendUser;
  allowedPages: string[];
  allowedActions: string[];
  defaultPage: string;
}

interface AuthContextType {
  user: BackendUser | null;
  session: Session | null;
  loading: boolean;
  // True when a session that existed in this tab was rejected by the backend
  // (timed out, revoked, backend restarted). The gate uses it to explain the
  // redirect instead of silently landing the user on the sign-in form.
  expired: boolean;
  signIn: (email: string, password: string) => Promise<Session>;
  signInWithIap: () => Promise<Session>;
  signOut: () => Promise<void>;
  canAccess: (area: NavArea) => boolean;
  can: (action: string) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// How often a live session is re-checked against the backend while the tab
// is open, and the minimum gap between focus-triggered checks.
const REVALIDATE_MS = 60_000;
const FOCUS_THROTTLE_MS = 15_000;

function toSession(res: LoginResponse): Session {
  return {
    user: res.user,
    allowedPages: res.allowed_pages,
    allowedActions: res.allowed_actions,
    defaultPage: res.default_page,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const hasSession = useRef(false);
  useEffect(() => {
    hasSession.current = session !== null;
  }, [session]);

  useEffect(() => {
    let active = true;
    backend
      .me()
      .then((res) => {
        if (active) setSession(toSession(res));
      })
      .catch((err) => {
        // 401 is the normal "not signed in" path; anything else is worth
        // surfacing while the backend is a local dev dependency.
        if (!(err instanceof BackendError) || err.status !== 401) {
          console.error("Session check failed", err);
        }
        if (active) setSession(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Any backend 401 while a session is live means it is gone: end it here so
  // the gate redirects immediately rather than on the next reload.
  useEffect(() => {
    function onUnauthenticated() {
      if (!hasSession.current) return;
      setSession(null);
      setExpired(true);
    }
    window.addEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated);
    return () =>
      window.removeEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated);
  }, []);

  // Re-check a live session periodically and when the tab regains focus, so
  // an idle tab whose cookie has expired is bounced without waiting for the
  // user to click something that calls the API.
  useEffect(() => {
    if (!session) return;
    let lastCheck = Date.now();

    async function revalidate() {
      lastCheck = Date.now();
      try {
        const res = await backend.me();
        setSession(toSession(res));
      } catch {
        // A 401 has already fired UNAUTHENTICATED_EVENT. Anything else
        // (network blip, 5xx) leaves the session as-is; the proxy still
        // blocks the next navigation if the session is really gone.
      }
    }

    function onVisible() {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastCheck < FOCUS_THROTTLE_MS) return;
      void revalidate();
    }

    const timer = window.setInterval(revalidate, REVALIDATE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [session]);

  const signIn = useCallback(async (email: string, password: string) => {
    const next = toSession(await backend.login(email, password));
    setSession(next);
    setExpired(false);
    return next;
  }, []);

  const signInWithIap = useCallback(async () => {
    const next = toSession(await backend.iapLogin());
    setSession(next);
    setExpired(false);
    return next;
  }, []);

  // Under Ping, sign-out has to be a full-page navigation to the backend's
  // logout route so the IdP session ends too; a fetch to POST /auth/logout
  // would only clear our cookie and the next login would silently re-auth.
  const signOut = useCallback(async () => {
    let config = null;
    try {
      config = await backend.authConfig();
    } catch {
      // No config endpoint yet: dev-mode logout below.
    }
    if (config?.mode === "ping" && config.logout_url) {
      setSession(null);
      window.location.assign(browserAuthUrl(config.logout_url));
      return;
    }
    try {
      await backend.logout();
    } finally {
      setSession(null);
      setExpired(false);
      // A deliberate sign-out keeps no return path: the next person must not land on this user's page.
      window.location.replace(config?.mode === "iap" ? "/signed-out" : "/login");
    }
  }, []);

  const canAccess = useCallback(
    (area: NavArea) => canAccessWith(session?.allowedPages, area),
    [session]
  );

  const can = useCallback(
    (action: string) => session?.allowedActions.includes(action) ?? false,
    [session]
  );

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        loading,
        expired,
        signIn,
        signInWithIap,
        signOut,
        canAccess,
        can,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
