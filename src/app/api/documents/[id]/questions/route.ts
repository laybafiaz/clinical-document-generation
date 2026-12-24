import { NextResponse } from "next/server";
import { sessionUser } from "@/lib/server/sessionAuth";
import { getDeps } from "@/server/deps";
import { documentQuestions } from "@/server/documents/answers";
import { locateDocument, refusal } from "@/server/documents/answerRoutes";
import { HttpError } from "@/server/errors";

export const runtime = "nodejs";

// What the document's skill asks its author before generation (lib/questions.ts QuestionsView): each input with
// its question, why it is asked and the current answer; each structuring question; `complete`; and `next`, at
// most two unanswered and unskipped items in outline order. Anyone who may open the document may read it.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser(req);
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const located = await locateDocument(user, id);
    if (!located.ok) return located.response;
    return NextResponse.json(await documentQuestions(getDeps(), id, located.skill));
  } catch (err) {
    if (err instanceof HttpError) return refusal(err);
    throw err;
  }
}
