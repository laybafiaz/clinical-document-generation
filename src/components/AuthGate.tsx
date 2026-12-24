"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { NotAllowed } from "@/components/ui/NotAllowed";
import { backend } from "@/lib/client/backend";
import { canKnowledgeRoute, areaFromPath, isSkillRecordPath, loginHref, pathForDefaultPage } from "@/lib/rbac";

function Spinner({ label }: { label: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div
        className="h-10 w-10 animate-spin rounded-full border-2 border-accent border-t-transparent"
        role="status"
        aria-label={label}
      />
    </div>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const { session, loading, expired, canAccess } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  // /login, the simulated Ping screen, the persona previews, and the
  // post-logout page sit outside the gate. /signed-out must stay public:
  // treating it as protected sent a finished Ping login back to the
  // signed-out page after MFA.
  // Everything else is also guarded server-side by src/proxy.ts; this gate
  // is the in-tab half (expiry while the app is open).
  const isLogin = pathname === "/login" || pathname.startsWith("/login/");
  const isSignedOut = pathname === "/signed-out";
  const isPublic = isLogin || isSignedOut;
  const area = areaFromPath(pathname);
  const routeAllowed = pathname.startsWith("/knowledge")
    ? canKnowledgeRoute(session?.allowedPages, pathname)
    : !area || canAccess(area);
  const knowledgeEnabled = Boolean(
    session?.allowedPages.some((page) => page === "knowledge" || page.startsWith("knowledge-")),
  );
  // Without Skill Studio, /skills/:id is only for a skill this person was asked to test.
  // The API decides; anything it refuses goes home before the page renders.
  const testerSkillId =
    session && isSkillRecordPath(pathname) && !canAccess("skills")
      ? decodeURIComponent(pathname.split("/").filter(Boolean)[1])
      : "";
  const [allowedSkillId, setAllowedSkillId] = useState("");

  useEffect(() => {
    if (loading) return;
    // A session on the signed-out page means login just finished (or the
    // cookie is still valid). Open the landing page instead of the sign-out copy.
    if (session && isSignedOut) {
      router.replace(pathForDefaultPage(session.defaultPage));
      return;
    }
    if (!session && !isPublic) {
      // No return path: the next sign-in always opens home.
      router.replace(loginHref(null, expired ? "session_expired" : null));
      return;
    }
    if (!session) return;
    // Signed in but out of scope for this area: send them to the landing page
    // the backend picked for their persona rather than back to sign-in.
    if (!routeAllowed && !isSkillRecordPath(pathname) && !pathname.startsWith("/knowledge")) {
      router.replace(pathForDefaultPage(session.defaultPage));
    }
    if (pathname.startsWith("/knowledge") && !knowledgeEnabled) {
      router.replace(pathForDefaultPage(session.defaultPage));
    }
  }, [session, loading, expired, isPublic, isSignedOut, pathname, area, router, canAccess, routeAllowed, knowledgeEnabled]);

  useEffect(() => {
    if (!testerSkillId || !session) return;
    let alive = true;
    backend
      .getSkill(testerSkillId)
      .then(() => {
        if (alive) setAllowedSkillId(testerSkillId);
      })
      .catch(() => {
        if (alive) router.replace(pathForDefaultPage(session.defaultPage));
      });
    return () => {
      alive = false;
    };
  }, [testerSkillId, session, router]);

  if (isLogin) return <>{children}</>;

  if (isSignedOut) {
    if (loading || session) return <Spinner label="Checking session" />;
    return <>{children}</>;
  }

  if (loading) return <Spinner label="Checking session" />;

  if (!session) return null;

  if (pathname.startsWith("/knowledge") && !knowledgeEnabled) return null;
  if (!routeAllowed && pathname.startsWith("/knowledge")) return <NotAllowed />;
  if (!routeAllowed && !isSkillRecordPath(pathname)) return null;
  if (testerSkillId && allowedSkillId !== testerSkillId) return <Spinner label="Checking access" />;

  return <>{children}</>;
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <Gate>{children}</Gate>
    </AuthProvider>
  );
}
