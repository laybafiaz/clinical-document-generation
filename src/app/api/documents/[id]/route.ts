import { NextResponse } from "next/server";
import type { Skill, Unit } from "@/lib/types";
import { ensureReady } from "@/lib/seed";
import { removeDoc, store, unitsForDoc } from "@/lib/store";
import { UNITS_UNAVAILABLE, ensureCanvasDocument } from "@/server/documents/canvasSkill";
import { deleteDocumentUploads } from "@/server/documents/files";
import { getDeps } from "@/server/deps";
import { HttpError } from "@/server/errors";
import { withDocumentLock } from "@/server/locks";
import {
  documentAccessDenied,
  documentReadDenied,
  isUser,
  requireAction,
  sessionUser,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await sessionUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  await ensureReady();
  const { id } = await params;
  let doc = store.docs.get(id);
  if (!doc) {
    try {
      const saved = (await getDeps().documents.list()).find((row) => row.id === id);
      if (saved && !(await documentReadDenied(user, id, saved.owner))) {
        doc = (await ensureCanvasDocument(saved)) ?? undefined;
      }
    } catch (err) {
      console.error(JSON.stringify({ at: "documents.get.hydrate", id, error: err instanceof Error ? err.message : String(err) }));
      // The saved sections could not be read: say so, rather than open the document blank or call it unknown.
      if (err instanceof HttpError && err.code === UNITS_UNAVAILABLE) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
      }
    }
  }
  if (!doc) {
    return NextResponse.json(
      { error: `Unknown document: ${id}` },
      { status: 404 }
    );
  }
  const blocked = await documentReadDenied(user, id, doc.owner);
  if (blocked) return blocked;
  const skill = store.skills.get(doc.skillId);
  if (!skill) {
    return NextResponse.json(
      { error: `Skill ${doc.skillId} missing for document ${id}` },
      { status: 500 }
    );
  }
  return NextResponse.json({
    doc,
    units: inSkillOrder(unitsForDoc(id), skill),
    skill,
  });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAction(req, "docgen.create");
  if (!isUser(user)) return user;
  await ensureReady();
  const { id } = await params;
  const doc = store.docs.get(id);
  if (!doc) {
    return NextResponse.json(
      { error: `Unknown document: ${id}` },
      { status: 404 }
    );
  }
  const blocked = documentAccessDenied(user, doc.owner);
  if (blocked) return blocked;
  const deps = getDeps();
  try {
    await withDocumentLock(id, async () => {
      // Its uploads go first: if that fails the document is still there to delete again.
      await deleteDocumentUploads(deps, id);
      await deps.documents.remove(id, user.name.trim() || user.email, deps.now());
      removeDoc(id);
    });
  } catch (err) {
    console.error(JSON.stringify({ at: "documents.delete.record", id, error: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ error: "The document could not be deleted. Try again." }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}

// Contract: units come back in skill-section order (the store sorts
// lexicographically, which is not document order).
function inSkillOrder(units: Unit[], skill: Skill): Unit[] {
  const order = new Map(skill.sections.map((s, i) => [s.id, i]));
  return [...units].sort(
    (a, b) =>
      (order.get(a.sectionId) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(b.sectionId) ?? Number.MAX_SAFE_INTEGER)
  );
}
