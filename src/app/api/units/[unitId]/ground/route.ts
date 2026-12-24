import { NextResponse } from "next/server";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import { documentEvidence } from "@/server/documents/evidence";
import { getDeps } from "@/server/deps";
import { HttpError } from "@/server/errors";
import { errorResponse, assertSameOrigin } from "@/server/http";
import { documentReadDenied, isUser, requireAction } from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

// Ground a unit against the Content Library: derive a query from the section's
// expectation + heading (+ current content), retrieve evidence, return it. Pure
// read - never mutates. The SME picks evidence, then Save fill (with citations
// + ground provenance) via /action.
export async function POST(req: Request, { params }: { params: Promise<{ unitId: string }> }) {
  const user = await requireAction(req, "docgen.generate");
  if (!isUser(user)) return user;
  await ensureReady();
  const { unitId: rawUnitId } = await params;
  const unitId = decodeURIComponent(rawUnitId);
  const unit = store.units.get(unitId);
  if (!unit) {
    return NextResponse.json({ error: `Unknown unit: ${unitId}` }, { status: 404 });
  }
  const doc = store.docs.get(unit.docId);
  const blocked = await documentReadDenied(user, unit.docId, doc?.owner);
  if (blocked) return blocked;
  const skill = doc && store.skills.get(doc.skillId);
  const section = skill?.sections.find((s) => s.id === unit.sectionId);

  // An explicit query overrides the derived one (used by "refine" in the UI).
  const body = (await req.json().catch(() => null)) as { query?: string } | null;
  const derived = [section?.heading ?? unit.heading, section?.expectation ?? "", unit.contentMd].join(" ").trim();
  const query = (typeof body?.query === "string" ? body.query.trim() : "") || derived;

  try {
    assertSameOrigin(req);
    if (body?.query !== undefined && typeof body.query !== "string")
      throw new HttpError(422, "invalid_request", "Query must be text.");
    const evidence = await documentEvidence(getDeps(), false, doc?.sourceIds ?? [], query);
    return NextResponse.json({ query, evidence });
  } catch (error) {
    return errorResponse(
      error instanceof HttpError ? error : new HttpError(500, "internal", "Evidence search failed."),
      "ground",
    );
  }
}
