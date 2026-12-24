import { NextResponse } from "next/server";
import { isUser, requireAction, sectionEditRefusals, sessionUser } from "@/lib/server/sessionAuth";
import { getDeps } from "@/server/deps";
import { locateDocument, refusal } from "@/server/documents/answerRoutes";
import { applyDecisions, documentDecisions } from "@/server/documents/decisions";
import { HttpError } from "@/server/errors";
import { assertSameOrigin } from "@/server/http";

export const runtime = "nodejs";

// The decisions the current draft leaves its author (lib/decisions.ts DecisionsView): one per NEEDS_AUTHOR
// section, numbered in outline order, each with its reason, evidence, options, default and the author's answer.
// Anyone who may open the document may read it.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser(req);
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const located = await locateDocument(user, id);
    if (!located.ok) return located.response;
    return NextResponse.json(await documentDecisions(getDeps(), id, located.skill));
  } catch (err) {
    if (err instanceof HttpError) return refusal(err);
    throw err;
  }
}

// Answer decisions: {answers: [{number | sectionId, option, value?}]}. Returns {applied, unread, regenerate,
// decisions}: what was recorded, what was not and why (an unknown number, an option not offered, a missing or too
// long value, a decision answered twice, or one already answered whose answer still holds), and the section ids to redraft with the generate route's
// {sectionIds, regenerate: true}. Values are never logged. No answer approves a section.
// An invited author (DF-73) answers only for the sections they may change: a decision for a locked section or
// one not given to them is unread (section_locked / section_not_assigned), and a reply none of whose decisions they
// may change is refused whole with 403 sections_not_editable.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireAction(req, "docgen.generate");
  if (!isUser(user)) return user;
  const { id } = await params;
  try {
    assertSameOrigin(req);
    const located = await locateDocument(user, id);
    if (!located.ok) return located.response;
    const body = await req.json().catch(() => undefined);
    const editRefusal = await sectionEditRefusals(user, id, located.owner);
    const result = await applyDecisions(getDeps(), id, located.skill, body, { email: user.email, name: user.name }, editRefusal);
    const refused = result.unread.filter((item) => item.reason === "section_locked" || item.reason === "section_not_assigned");
    if (!result.applied.length && refused.length && refused.length === result.unread.length) {
      return refusal(
        new HttpError(403, "sections_not_editable", "You cannot change the sections these decisions are for.", { unread: refused }),
      );
    }
    return NextResponse.json({ applied: result.applied, unread: result.unread, regenerate: result.regenerate, decisions: result.view });
  } catch (err) {
    if (err instanceof HttpError) return refusal(err);
    throw err;
  }
}
