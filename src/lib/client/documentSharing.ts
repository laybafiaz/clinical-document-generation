// Other authors on a document (DF-73): the calls behind the document page's Share dialog, and what the
// signed-in person may change. GET /sharing drives the whole page: who is invited, which sections are locked,
// and the caller's own role and editable sections.

import { apiRequest } from "./backend";

export type DocumentRole = "owner" | "collaborator" | "reader";

export interface Collaborator {
  email: string;
  name: string;
  // "document": every section that is not locked; "sections": only section_ids.
  scope: "document" | "sections";
  section_ids: string[];
  invited_by: string;
  invited_at: string;
}

export interface SharingSection {
  id: string;
  heading: string;
}

export interface SharingView {
  collaborators: Collaborator[];
  locked_section_ids: string[];
  sections: SharingSection[];
  me: { role: DocumentRole; editable_section_ids: string[] };
}

export interface Invitee {
  email: string;
  name: string;
  invited: boolean;
}

// The server's own wording, so the page and a refused change say the same thing.
export const NOT_ASSIGNED_MESSAGE = "This section is not assigned to you.";
export const LOCKED_MESSAGE = "This section is locked by the document's author.";
export const READER_MESSAGE = "You can read this document. Only its authors can change it.";

const base = (docId: string) => `/documents/${encodeURIComponent(docId)}`;
const jsonBody = (body: unknown): RequestInit => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function getSharing(docId: string): Promise<SharingView> {
  return apiRequest<SharingView>(`${base(docId)}/sharing`);
}

export async function searchInvitees(docId: string, q: string): Promise<Invitee[]> {
  return (await apiRequest<{ users: Invitee[] }>(`${base(docId)}/invitees?q=${encodeURIComponent(q.trim())}`)).users;
}

// Invites someone, or changes their sections when they are already invited. No sections: the whole document.
export function inviteAuthor(docId: string, email: string, sectionIds: string[]): Promise<SharingView> {
  return apiRequest<SharingView>(`${base(docId)}/collaborators`, { method: "POST", ...jsonBody({ email, section_ids: sectionIds }) });
}

export function removeAuthor(docId: string, email: string): Promise<SharingView> {
  return apiRequest<SharingView>(`${base(docId)}/collaborators/${encodeURIComponent(email)}`, { method: "DELETE" });
}

// Replaces the locked list with sectionIds.
export function setSectionLocks(docId: string, sectionIds: string[]): Promise<SharingView> {
  return apiRequest<SharingView>(`${base(docId)}/locks`, { method: "PUT", ...jsonBody({ section_ids: sectionIds }) });
}

// Why the signed-in person cannot change a section, or null when they can. No sharing view (it failed to load,
// or the server has no sharing yet) leaves the page as it was: the server still refuses what it must.
export function sectionBlock(view: SharingView | null, sectionId: string): string | null {
  if (!view || view.me.role === "owner" || view.me.editable_section_ids.includes(sectionId)) return null;
  if (view.me.role === "reader") return READER_MESSAGE;
  return view.locked_section_ids.includes(sectionId) ? LOCKED_MESSAGE : NOT_ASSIGNED_MESSAGE;
}

// The line above the document for someone who is not its author, or null for its author.
export function sharingNotice(view: SharingView | null): string | null {
  if (!view || view.me.role === "owner") return null;
  if (view.me.role === "reader") return READER_MESSAGE;
  if (!view.me.editable_section_ids.length) return "You were invited to this document, but none of its sections are open to you right now.";
  return "You were invited to author this document. You can change the sections marked Yours; the rest is read-only.";
}

// What an invited author was given, in words: "Whole document" or the section headings.
export function scopeLabel(person: Collaborator, sections: SharingSection[]): string {
  if (person.scope === "document") return "Whole document";
  const headings = sections.filter((section) => person.section_ids.includes(section.id)).map((section) => section.heading);
  return headings.length ? headings.join(", ") : "No sections";
}
