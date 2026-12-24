import { z } from "zod";
import { ensureReady } from "../../lib/seed";
import { store } from "../../lib/store";
import { canDo, canPage } from "../auth/rbac";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { withDocumentLock } from "../locks";
import { notifyDocumentAuthorInvited } from "../notifications/notify";
import { normalizeEmail } from "../../shared/email";
import type { User } from "../users/store";
import { canvasSkillFromRecord } from "./canvasSkill";
import type { DocumentAudit, DocumentRecord } from "./store";

// Additional authors on a document (DF-73). The document's author invites other Document Authors to write
// the whole document or chosen sections, and locks sections nobody else may change. Kept beside the document in
// the bucket (documents/{id}/sharing.json), so it needs no schema change and survives a restart.
//
// Every change (invite, removal, locks) reads, changes and writes sharing.json holding the document's lock
// (locks.ts withDocumentLock, the lock the download audit and decisions take), so two changes on one instance
// never lose each other's update. The lock is per instance: the object store has no generation precondition
// (data/gcs.ts ObjectStore writes unconditionally), so two Cloud Run instances changing one document's sharing in
// the same moment can still lose one change. Each change is on the document's audit trail.

export const Collaborator = z.object({
  email: z.string(),
  name: z.string(),
  // "document": every section that is not locked; "sections": only section_ids.
  scope: z.enum(["document", "sections"]),
  section_ids: z.array(z.string()),
  invited_by: z.string(),
  invited_at: z.string(),
});
export type Collaborator = z.output<typeof Collaborator>;

export const DocumentSharing = z.object({
  collaborators: z.array(Collaborator).default([]),
  locked_section_ids: z.array(z.string()).default([]),
});
export type DocumentSharing = z.output<typeof DocumentSharing>;

export const InviteAuthorRequest = z.object({
  email: z.string(),
  // Omitted or empty: the whole document.
  section_ids: z.array(z.string()).default([]),
});
export const SectionLocksRequest = z.object({ section_ids: z.array(z.string()) });

export type DocumentRole = "owner" | "collaborator" | "reader";

const EMPTY: DocumentSharing = { collaborators: [], locked_section_ids: [] };
const SAFE_ID = /^[A-Za-z0-9._-]{1,120}$/;

function sharingKey(documentId: string): string {
  if (!SAFE_ID.test(documentId)) throw new HttpError(404, "not_found", "Document not found.");
  return `documents/${documentId}/sharing.json`;
}

// --- reading ----------------------------------------------------------------------------------------------------

export async function readSharing(deps: Pick<Deps, "objects">, documentId: string): Promise<DocumentSharing> {
  const text = await deps.objects.readText(sharingKey(documentId));
  if (!text) return EMPTY;
  try {
    return DocumentSharing.parse(JSON.parse(text));
  } catch {
    return EMPTY;
  }
}

async function writeSharing(deps: Deps, documentId: string, sharing: DocumentSharing): Promise<void> {
  await deps.objects.writeText(sharingKey(documentId), JSON.stringify(sharing, null, 2), "application/json");
}

const same = (a: string | undefined, b: string | undefined) => normalizeEmail(a) === normalizeEmail(b) && normalizeEmail(a) !== "";

export function collaboratorFor(sharing: DocumentSharing, email: string): Collaborator | undefined {
  return sharing.collaborators.find((item) => same(item.email, email));
}

// Who the person is on this document: its author, an invited author, or (a Business Administrator) a reader.
// null: none of these, so the document is not theirs to see.
export function roleOn(user: { email: string; persona: string }, owner: string, sharing: DocumentSharing): DocumentRole | null {
  if (same(owner, user.email)) return "owner";
  if (user.persona === "document-creator" && collaboratorFor(sharing, user.email)) return "collaborator";
  if (user.persona === "business-admin") return "reader";
  return null;
}

// Whether the person may change this section. The owner may change any section, locked or not; an invited author
// only the sections they were given that are not locked; a reader none.
export function canEditSection(user: { email: string; persona: string }, owner: string, sharing: DocumentSharing, sectionId: string): boolean {
  const role = roleOn(user, owner, sharing);
  if (role === "owner") return true;
  if (role !== "collaborator") return false;
  if (sharing.locked_section_ids.includes(sectionId)) return false;
  const mine = collaboratorFor(sharing, user.email)!;
  return mine.scope === "document" || mine.section_ids.includes(sectionId);
}

// The documents someone has been invited to, read from every document's sharing file.
export async function sharedDocumentIds(deps: Pick<Deps, "objects">, email: string): Promise<Set<string>> {
  const keys = (await deps.objects.list("documents/")).filter((key) => key.endsWith("/sharing.json"));
  const ids = new Set<string>();
  await Promise.all(
    keys.map(async (key) => {
      const id = key.slice("documents/".length, -"/sharing.json".length);
      if (!SAFE_ID.test(id)) return;
      if (collaboratorFor(await readSharing(deps, id), email)) ids.add(id);
    }),
  );
  return ids;
}

// --- the document and its sections ------------------------------------------------------------------------------

async function documentFor(deps: Deps, documentId: string): Promise<DocumentRecord> {
  const document = (await deps.documents.list()).find((row) => row.id === documentId);
  if (!document) throw new HttpError(404, "not_found", "Document not found.");
  return document;
}

export interface SectionRef {
  id: string;
  heading: string;
}

async function sectionsOf(deps: Deps, document: DocumentRecord): Promise<SectionRef[]> {
  await ensureReady();
  const seeded = store.skills.get(document.skill_id);
  const skill = seeded ?? (await deps.skills.get(document.skill_id).then((record) => (record ? canvasSkillFromRecord(record) : undefined)));
  return (skill?.sections ?? []).map((section) => ({ id: section.id, heading: section.heading }));
}

async function visible(deps: Deps, user: User, documentId: string): Promise<{ document: DocumentRecord; sharing: DocumentSharing; role: DocumentRole }> {
  if (!canPage(user.persona, "documents") && !canPage(user.persona, "document")) throw new HttpError(403, "forbidden", "Not allowed.");
  const document = await documentFor(deps, documentId);
  const sharing = await readSharing(deps, documentId);
  const role = roleOn(user, document.owner, sharing);
  if (!role) throw new HttpError(404, "not_found", "Document not found.");
  return { document, sharing, role };
}

async function owned(deps: Deps, user: User, documentId: string) {
  const found = await visible(deps, user, documentId);
  if (found.role !== "owner" || !canDo(user.persona, "docgen.create")) {
    throw new HttpError(403, "forbidden", "Only the document's author can invite authors or lock sections.");
  }
  return found;
}

// --- the API ----------------------------------------------------------------------------------------------------

export interface SharingView extends DocumentSharing {
  sections: SectionRef[];
  me: { role: DocumentRole; editable_section_ids: string[] };
}

function view(user: User, document: DocumentRecord, sharing: DocumentSharing, role: DocumentRole, sections: SectionRef[]): SharingView {
  const editable = sections.filter((section) => canEditSection(user, document.owner, sharing, section.id)).map((section) => section.id);
  return { ...sharing, sections, me: { role, editable_section_ids: editable } };
}

export async function getSharing(deps: Deps, user: User, documentId: string): Promise<SharingView> {
  const { document, sharing, role } = await visible(deps, user, documentId);
  return view(user, document, sharing, role, await sectionsOf(deps, document));
}

function checkSections(requested: string[], sections: SectionRef[]): string[] {
  const known = new Set(sections.map((section) => section.id));
  const ids = [...new Set(requested.map((id) => id.trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new HttpError(422, "unknown_section", "A section is not in this document.", { section_ids: unknown });
  return ids;
}

// Lines on the document's audit trail for a sharing change, written by the caller holding the document's lock.
// They name the actor and an invited author by name and the sections by id; never an email.
async function appendAudit(deps: Deps, user: User, documentId: string, lines: Omit<DocumentAudit, "at_iso" | "who">[]): Promise<void> {
  if (!lines.length) return;
  const current = await deps.documents.currentOf(documentId);
  if (!current) return;
  const now = deps.now();
  const who = user.name.trim() || "The document's author";
  const audit = lines.map((line) => ({ ...line, at_iso: now.toISOString(), who }));
  await deps.documents.record({ ...current.document, audit: [...current.document.audit, ...audit] }, now, current.writtenAt);
}

const nameOf = (person: { name: string }) => person.name.trim() || "an author";

// Invite, or change what an invited author may write. No sections given: the whole document.
export async function inviteAuthor(deps: Deps, user: User, documentId: string, input: z.output<typeof InviteAuthorRequest>): Promise<SharingView> {
  const { document, next, sections, entry, sectionIds } = await withDocumentLock(documentId, async () => {
    const { document, sharing } = await owned(deps, user, documentId);
    const invitee = await deps.users.get(normalizeEmail(input.email));
    if (!invitee || invitee.status !== "active") throw new HttpError(422, "unknown_user", "No active user has that email.");
    if (same(invitee.email, document.owner)) throw new HttpError(422, "already_author", "You are already this document's author.");
    if (invitee.persona !== "document-creator") throw new HttpError(422, "not_a_document_author", "Only Document Authors can be invited to write a document.");
    const sections = await sectionsOf(deps, document);
    const sectionIds = checkSections(input.section_ids, sections);
    const entry: Collaborator = {
      email: normalizeEmail(invitee.email),
      name: invitee.name,
      scope: sectionIds.length ? "sections" : "document",
      section_ids: sectionIds,
      invited_by: normalizeEmail(user.email),
      invited_at: deps.now().toISOString(),
    };
    const next: DocumentSharing = {
      ...sharing,
      collaborators: [...sharing.collaborators.filter((item) => !same(item.email, entry.email)), entry],
    };
    await writeSharing(deps, documentId, next);
    const what = sectionIds.length ? `sections: ${sectionIds.join(", ")}` : "the whole document";
    await appendAudit(deps, user, documentId, [{ at: "Invited", action: `Invited ${nameOf(invitee)} to author ${what}` }]);
    return { document, next, sections, entry, sectionIds };
  });
  // The notice goes out once the lock is let go: a slow inbox does not hold up the next sharing change.
  const headings = sections.filter((section) => sectionIds.includes(section.id)).map((section) => section.heading);
  await notifyDocumentAuthorInvited(deps, entry.email, { id: documentId, title: document.title }, user.name || user.email, headings);
  return view(user, document, next, "owner", sections);
}

export async function removeAuthor(deps: Deps, user: User, documentId: string, email: string): Promise<SharingView> {
  return withDocumentLock(documentId, async () => {
    const { document, sharing } = await owned(deps, user, documentId);
    const removed = collaboratorFor(sharing, email);
    if (!removed) throw new HttpError(404, "not_a_collaborator", "That person is not an author on this document.");
    const next: DocumentSharing = { ...sharing, collaborators: sharing.collaborators.filter((item) => !same(item.email, email)) };
    await writeSharing(deps, documentId, next);
    await appendAudit(deps, user, documentId, [{ at: "Removed", action: `Removed ${nameOf(removed)} as an author` }]);
    return view(user, document, next, "owner", await sectionsOf(deps, document));
  });
}

// The sections nobody but the document's author may change. Replaces the whole set.
export async function setSectionLocks(deps: Deps, user: User, documentId: string, sectionIds: string[]): Promise<SharingView> {
  return withDocumentLock(documentId, async () => {
    const { document, sharing } = await owned(deps, user, documentId);
    const sections = await sectionsOf(deps, document);
    const next: DocumentSharing = { ...sharing, locked_section_ids: checkSections(sectionIds, sections) };
    await writeSharing(deps, documentId, next);
    const locked = next.locked_section_ids.filter((id) => !sharing.locked_section_ids.includes(id));
    const unlocked = sharing.locked_section_ids.filter((id) => !next.locked_section_ids.includes(id));
    await appendAudit(deps, user, documentId, [
      ...(locked.length ? [{ at: "Locked", action: `Locked sections: ${locked.join(", ")}` }] : []),
      ...(unlocked.length ? [{ at: "Unlocked", action: `Unlocked sections: ${unlocked.join(", ")}` }] : []),
    ]);
    return view(user, document, next, "owner", sections);
  });
}

// Document Authors the document's author can invite: active, not the author, matching the search.
export async function inviteCandidates(deps: Deps, user: User, documentId: string, q: string): Promise<{ email: string; name: string; invited: boolean }[]> {
  const { document, sharing } = await owned(deps, user, documentId);
  const needle = q.trim().toLowerCase();
  return (await deps.users.list())
    .filter((person) => person.status === "active" && person.persona === "document-creator" && !same(person.email, document.owner))
    .filter((person) => !needle || `${person.name} ${person.email}`.toLowerCase().includes(needle))
    .slice(0, 20)
    .map((person) => ({ email: normalizeEmail(person.email), name: person.name, invited: Boolean(collaboratorFor(sharing, person.email)) }));
}
