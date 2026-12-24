import { isUser, requireAction } from "@/lib/server/sessionAuth";
import { NextResponse } from "next/server";
import { getDeps } from "@/server/deps";
import { saveAnswers } from "@/server/documents/answers";
import { locateDocument, refusal } from "@/server/documents/answerRoutes";
import { HttpError } from "@/server/errors";
import { assertSameOrigin } from "@/server/http";

export const runtime = "nodejs";

// The inputs apply to the whole document, so only its author answers them; an invited author may read them.
const ANSWERS_ARE_THE_AUTHORS =
  "Only the document's author can change its answers: they apply to the whole document. Invited authors can read them.";

// Store the author's answers: {answers: {key: value}, structuring?: {question: answer}, skipped?: [key],
// skippedStructuring?: [question]}. Only the keys and questions the skill asks are accepted (422 unknown_input /
// unknown_question); values are held to the contract's input limits, never logged and never echoed in a refusal.
// Returns the updated questions view, which carries the answers as GET .../questions does, and affectedSections,
// the section ids whose content the change touches, for "Regenerate affected sections". The document's author
// only: an invited author gets 403 owner_only.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireAction(req, "docgen.generate");
  if (!isUser(user)) return user;
  const { id } = await params;
  try {
    assertSameOrigin(req);
    const located = await locateDocument(user, id, { ownerOnly: ANSWERS_ARE_THE_AUTHORS });
    if (!located.ok) return located.response;
    const body = await req.json().catch(() => undefined);
    const saved = await saveAnswers(getDeps(), id, located.skill, body, user.email);
    return NextResponse.json({ ...saved.view, affectedSections: saved.affectedSections });
  } catch (err) {
    if (err instanceof HttpError) return refusal(err);
    throw err;
  }
}
