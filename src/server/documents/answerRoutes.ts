import { NextResponse } from "next/server";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import { documentReadDenied, samePrincipal, type SessionUser } from "@/lib/server/sessionAuth";
import type { SkillRecord } from "@/shared/api/skills";
import { getDeps } from "../deps";
import { HttpError } from "../errors";

// What the questions and answers routes share: the document as the other document routes find it, with the same
// access check, and the stored skill it was created from. Reading is open to the document's author, its invited
// authors (DF-73) and a Business Administrator; a change that is the author's alone says so with a 403.

export function refusal(error: HttpError): NextResponse {
  return NextResponse.json(
    { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } },
    { status: error.status },
  );
}

export type Located = { ok: true; skill: SkillRecord; owner: string } | { ok: false; response: NextResponse };

// ownerOnly: the message of the 403 (code owner_only) for anyone else who may read the document.
export interface LocateOptions {
  ownerOnly?: string;
}

// The document's skill, once the person may see the document: the canvas copy when the process holds one, else
// the saved row (after a restart). 404 for a document the person may not see, as GET /api/documents/:id says.
export async function locateDocument(user: SessionUser, id: string, options: LocateOptions = {}): Promise<Located> {
  await ensureReady();
  const deps = getDeps();
  const canvas = store.docs.get(id);
  const saved = canvas ? undefined : (await deps.documents.currentOf(id))?.document;
  const owner = canvas?.owner ?? saved?.owner;
  const skillId = canvas?.skillId ?? saved?.skill_id;
  if (!canvas && !saved) return { ok: false, response: NextResponse.json({ error: `Unknown document: ${id}` }, { status: 404 }) };
  const blocked = await documentReadDenied(user, id, owner);
  if (blocked) return { ok: false, response: blocked };
  if (options.ownerOnly !== undefined && !samePrincipal(owner, user.email)) {
    return { ok: false, response: refusal(new HttpError(403, "owner_only", options.ownerOnly)) };
  }
  const skill = skillId ? await deps.skills.get(skillId) : null;
  if (!skill) return { ok: false, response: refusal(new HttpError(404, "skill_not_found", "That skill is not in the skill library.")) };
  return { ok: true, skill, owner: owner ?? "" };
}
