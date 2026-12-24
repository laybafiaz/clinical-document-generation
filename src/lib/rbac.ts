// Route-level access rules. The permission data (`allowed_pages` /
// `allowed_actions`) comes with the session; this module maps routes onto
// those page keys.

import { DOCUMENTS_AVAILABLE } from "./features";

export type NavArea =
  | "home"
  | "docgen"
  | "skills"
  | "library"
  | "playground"
  | "knowledge"
  | "knowledge-review"
  | "knowledge-standards"
  | "knowledge-benchmarks";

// Our nav areas -> the page keys carried on the session (`src/server/auth/`).
const AREA_PAGE: Record<NavArea, string> = {
  home: "home",
  knowledge: "knowledge",
  "knowledge-review": "knowledge-review",
  "knowledge-standards": "knowledge-standards",
  "knowledge-benchmarks": "knowledge-benchmarks",
  docgen: "documents",
  skills: "skills",
  library: "knowledge",
  playground: "playground",
};

export function canAccessWith(allowedPages: string[] | undefined, area: NavArea): boolean {
  if (!allowedPages) return false;
  if (area === "docgen" && !DOCUMENTS_AVAILABLE) return false;
  return allowedPages.includes(AREA_PAGE[area]);
}

export function canOpenReturnPath(allowedPages: string[] | undefined, pathname: string): boolean {
  if (isSkillRecordPath(pathname)) return true;
  const area = areaFromPath(pathname);
  if (!area) return true;
  return canAccessWith(allowedPages, area);
}

export function areaFromPath(pathname: string): NavArea | null {
  if (pathname === "/") return "home";
  if (pathname.startsWith("/knowledge")) return knowledgePageKey(pathname);
  if (pathname.startsWith("/docgen")) return "docgen";
  if (pathname.startsWith("/library")) return "library";
  if (pathname.startsWith("/playground")) return "playground";
  if (pathname.startsWith("/skills")) return "skills";
  return null;
}

// Home "Test skill" opens /skills/:id. Assigned testers may only have the
// home page (system admin), so this URL is not treated as the Skill Studio area.
export function isSkillRecordPath(pathname: string): boolean {
  const parts = pathname.split("/").filter(Boolean);
  return parts.length === 2 && parts[0] === "skills" && parts[1] !== "new";
}

// Landing route for the backend's `default_page`. Every persona opens home.
export function pathForDefaultPage(defaultPage: string): string {
  switch (defaultPage) {
    case "documents":
      return DOCUMENTS_AVAILABLE ? "/docgen" : "/";
    case "skills":
      return "/skills";
    case "knowledge":
      return "/knowledge/sources";
    case "publishing":
      return "/";
    default:
      return "/";
  }
}

// In-app return paths only - never an open redirect. Auth screens are not
// return targets: /signed-out as `next` sent a finished Ping login back to
// the signed-out page instead of the landing page.
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("://")) {
    return null;
  }
  const path = raw.split(/[?#]/, 1)[0];
  if (path === "/signed-out" || path === "/login" || path.startsWith("/login/")) {
    return null;
  }
  return raw;
}

export function loginHref(next?: string | null, error?: string | null): string {
  const params = new URLSearchParams();
  const path = safeReturnPath(next);
  if (path) params.set("next", path);
  if (error) params.set("error", error);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

export function knowledgePageKey(pathname: string): NavArea {
  if (pathname.startsWith("/knowledge/quality/benchmarks")) return "knowledge-benchmarks";
  if (pathname.startsWith("/knowledge/quality/review")) return "knowledge-review";
  if (pathname.startsWith("/knowledge/standards")) return "knowledge-standards";
  return "knowledge";
}
export function canKnowledgeRoute(allowedPages: string[] | undefined, pathname: string): boolean {
  if (pathname === "/knowledge" || pathname === "/knowledge/quality")
    return Boolean(
      allowedPages?.some((p) =>
        ["knowledge", "knowledge-review", "knowledge-benchmarks", "knowledge-standards"].includes(p),
      ),
    );
  return Boolean(allowedPages?.includes(AREA_PAGE[knowledgePageKey(pathname)]));
}
