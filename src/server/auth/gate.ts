import { canPage, canonicalPersona } from "./rbac";
import type { Deps } from "../deps";
import { signInWithIap } from "./login";
import { principalFromRequest } from "./principal";
import { sessionCookie } from "./session";

// The decision the proxy enforces before any page or route handler runs:
//   anonymous page   -> redirect to /login          anonymous API -> 401
//   dead session     -> /login?error=session_expired, cookie cleared
//   iap mode         -> nothing non-public without the front door's assertion;
//                       a known identity is signed in automatically on a page
//                       load when demo personas are not offered
export type GateDecision =
  | { kind: "next" }
  | { kind: "redirect"; location: string; setCookie?: string }
  | { kind: "json"; status: number; body: unknown; setCookie?: string };

const STATIC_ASSET = /\.[a-z0-9]+$/i;

export function isPublicPath(pathname: string): boolean {
  if (pathname.startsWith("/api/knowledge/assets/")) return false;
  if (pathname === "/login" || pathname.startsWith("/login/")) return true;
  if (pathname === "/signed-out") return true;
  if (pathname.startsWith("/_next/")) return true;
  // Routes that establish or describe a session decide for themselves (handle()).
  if (pathname === "/api/health" || pathname.startsWith("/api/auth/")) return true;
  return STATIC_ASSET.test(pathname);
}

function toLogin(url: URL, error?: string, setCookie?: string): GateDecision {
  const location = new URL("/login", url);
  if (error) location.searchParams.set("error", error);
  return { kind: "redirect", location: location.toString(), setCookie };
}

export async function gate(deps: Deps, request: Request): Promise<GateDecision> {
  const url = new URL(request.url);
  const { pathname } = url;
  const isApi = pathname.startsWith("/api/");
  const assertion = request.headers.get("x-goog-iap-jwt-assertion");
  const clear = sessionCookie(deps.config, null);
  const iap = deps.config.authMode === "iap";

  if (iap && !isPublicPath(pathname) && !assertion) {
    return isApi
      ? {
          kind: "json",
          status: 401,
          body: { error: { code: "not_authenticated", message: "Not signed in." } },
          setCookie: undefined,
        }
      : toLogin(url, undefined, undefined);
  }

  // Pages bootstrap the IAP identity (including /login itself, so an identity
  // is signed in wherever it lands); /login?error=... is excluded so a failed
  // exchange cannot redirect-loop; API paths never bootstrap.
  const autoSignIn = iap && !deps.config.iapDemoLogin && Boolean(assertion);
  const bootstrapPath =
    !isApi &&
    !pathname.startsWith("/_next/") &&
    !STATIC_ASSET.test(pathname) &&
    pathname !== "/signed-out" &&
    !pathname.startsWith("/login/") &&
    !(pathname === "/login" && url.searchParams.has("error"));
  if (autoSignIn && bootstrapPath) {
    const current = await principalFromRequest(deps, request);
    if (!current.ok) {
      const result = await signInWithIap(deps, assertion);
      if (result.ok)
        return {
          kind: "redirect",
          location: new URL("/", url).toString(),
          setCookie: sessionCookie(deps.config, result.token),
        };
      return toLogin(url, result.code, clear);
    }
  }

  if (isPublicPath(pathname)) return { kind: "next" };

  const result = await principalFromRequest(deps, request);
  if (result.ok) {
    const key =
      pathname === "/knowledge/quality/benchmarks" || pathname.startsWith("/knowledge/quality/benchmarks/")
        ? "knowledge-benchmarks"
        : pathname === "/knowledge/standards" || pathname.startsWith("/knowledge/standards/")
          ? "knowledge-standards"
          : null;
    if (key && !canPage(canonicalPersona(result.principal.user.persona) ?? "", key))
      return {
        kind: "json",
        status: 403,
        body: { error: { code: "forbidden", message: "This page is not available to your role." } },
      };
    return { kind: "next" };
  }
  const setCookie = result.clearCookie ? clear : undefined;
  if (isApi)
    return {
      kind: "json",
      status: result.status,
      body: { error: { code: result.code, message: result.message } },
      setCookie,
    };
  if (result.code === "not_authenticated") return toLogin(url, undefined, setCookie);
  return toLogin(url, result.code === "account_inactive" ? "account_inactive" : "session_expired", setCookie);
}
