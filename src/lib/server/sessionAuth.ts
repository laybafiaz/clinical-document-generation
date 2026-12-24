import { NextResponse } from "next/server";
import { principalFromRequest } from "@/server/auth/principal";
import { allowedActions, allowedPages } from "@/server/auth/rbac";
import { getDeps } from "@/server/deps";
import { canEditSection, readSharing, roleOn, type DocumentSharing } from "@/server/documents/sharing";

export type SessionUser = {
  email: string;
  name: string;
  persona: string;
  allowedPages: string[];
  allowedActions: string[];
};

export function samePrincipal(
  stored: string | undefined,
  email: string | undefined
): boolean {
  if (!stored || !email) return false;
  return stored.trim().toLowerCase() === email.trim().toLowerCase();
}

export function canViewSkill(
  user: SessionUser,
  skill: { status?: string; owner?: string }
): boolean {
  if (user.persona === "business-admin") return true;
  if (samePrincipal(skill.owner, user.email)) return true;
  return (skill.status ?? "published") === "published";
}

// The signed-in user for a route handler, resolved in process from the
// session cookie (and, in iap mode, the front door's assertion).
export async function sessionUser(req: Request): Promise<SessionUser | null> {
  const result = await principalFromRequest(getDeps(), req);
  if (!result.ok) return null;
  const { user } = result.principal;
  return { email: user.email, name: user.name, persona: user.persona, allowedPages: allowedPages(user.persona), allowedActions: allowedActions(user.persona) };
}

function denied(status: 401 | 403): NextResponse {
  return NextResponse.json(
    { error: status === 401 ? "Not signed in." : "Not allowed." },
    { status }
  );
}

export function isUser(
  value: SessionUser | NextResponse
): value is SessionUser {
  return !(value instanceof NextResponse);
}

export async function requireAction(
  req: Request,
  action: string
): Promise<SessionUser | NextResponse> {
  const user = await sessionUser(req);
  if (!user) return denied(401);
  if (!user.allowedActions.includes(action)) return denied(403);
  return user;
}

export async function requireAnyAction(
  req: Request,
  actions: string[]
): Promise<SessionUser | NextResponse> {
  const user = await sessionUser(req);
  if (!user) return denied(401);
  if (!actions.some((action) => user.allowedActions.includes(action))) {
    return denied(403);
  }
  return user;
}

export async function requirePage(
  req: Request,
  page: string
): Promise<SessionUser | NextResponse> {
  const user = await sessionUser(req);
  if (!user) return denied(401);
  if (!user.allowedPages.includes(page)) return denied(403);
  return user;
}

export function documentAccessDenied(
  user: SessionUser,
  owner: string | undefined
): NextResponse | null {
  const canPage =
    user.allowedPages.includes("documents") ||
    user.allowedPages.includes("document");
  if (!canPage) return denied(403);
  if (user.persona === "document-creator" && !samePrincipal(owner, user.email)) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }
  return null;
}

// documentAccessDenied, with the document's invited authors let in to read it (DF-73).
export async function documentReadDenied(
  user: SessionUser,
  docId: string,
  owner: string | undefined
): Promise<NextResponse | null> {
  const blocked = documentAccessDenied(user, owner);
  if (!blocked || blocked.status !== 404) return blocked;
  const sharing = await readSharing(getDeps(), docId);
  return roleOn(user, owner ?? "", sharing) === "collaborator" ? null : blocked;
}

// Why someone may not change a section: it is locked, or it was not given to them.
export type SectionRefusal = {
  reason: "section_locked" | "section_not_assigned";
  message: string;
};

function sectionRefusal(
  user: SessionUser,
  owner: string,
  sharing: DocumentSharing,
  sectionId: string
): SectionRefusal | null {
  if (canEditSection(user, owner, sharing, sectionId)) return null;
  return sharing.locked_section_ids.includes(sectionId)
    ? { reason: "section_locked", message: "This section is locked by the document's author." }
    : { reason: "section_not_assigned", message: "This section is not assigned to you." };
}

// A change to one section: its author may change any; an invited author only an unlocked section given to them.
// The author is answered without reading the sharing file.
export async function sectionEditDenied(
  user: SessionUser,
  docId: string,
  owner: string | undefined,
  sectionId: string
): Promise<NextResponse | null> {
  const blocked = documentAccessDenied(user, owner);
  if (samePrincipal(owner, user.email)) return blocked;
  if (blocked && blocked.status !== 404) return blocked;
  const sharing = await readSharing(getDeps(), docId);
  if (blocked && roleOn(user, owner ?? "", sharing) !== "collaborator") return blocked;
  const refusal = sectionRefusal(user, owner ?? "", sharing, sectionId);
  return refusal
    ? NextResponse.json({ error: refusal.message, code: refusal.reason }, { status: 403 })
    : null;
}

// For each section, why this person may not change it, or null when they may: never a refusal for its author.
export async function sectionEditRefusals(
  user: SessionUser,
  docId: string,
  owner: string | undefined
): Promise<(sectionId: string) => SectionRefusal | null> {
  if (samePrincipal(owner, user.email)) return () => null;
  const sharing = await readSharing(getDeps(), docId);
  return (sectionId) => sectionRefusal(user, owner ?? "", sharing, sectionId);
}

// The sections of a document this person may change: every section for its author, the assigned unlocked ones
// for an invited author.
export async function editableSectionFilter(
  user: SessionUser,
  docId: string,
  owner: string | undefined
): Promise<(sectionId: string) => boolean> {
  const refusals = await sectionEditRefusals(user, docId, owner);
  return (sectionId) => refusals(sectionId) === null;
}
