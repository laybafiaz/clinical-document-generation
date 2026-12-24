import { NextResponse } from "next/server";
import { citationProblem } from "@/server/documents/citations";
import type {
  Citation,
  CorrectionEvent,
  CorrectionType,
  Unit,
} from "@/lib/types";
import { ensureReady } from "@/lib/seed";
import { recordEvent, store, upsertUnit } from "@/lib/store";
import { getDeps } from "@/server/deps";
import { saveUnits } from "@/server/documents/units";
import {
  sectionEditDenied,
  isUser,
  requireAction,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

const TYPES: CorrectionType[] = [
  "FILL_PLACEHOLDER",
  "OVERRIDE_WRONG",
  "ACCEPT",
  "FLAG",
];

export async function POST(
  req: Request,
  { params }: { params: Promise<{ unitId: string }> }
) {
  const user = await requireAction(req, "docgen.approve");
  if (!isUser(user)) return user;
  await ensureReady();
  const { unitId: rawUnitId } = await params;
  const unitId = decodeURIComponent(rawUnitId); // ids contain ":"
  const existing = store.units.get(unitId);
  if (!existing) {
    return NextResponse.json(
      { error: `Unknown unit: ${unitId}` },
      { status: 404 }
    );
  }
  const doc = store.docs.get(existing.docId);
  const blocked = await sectionEditDenied(user, existing.docId, doc?.owner, existing.sectionId);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as {
    type?: CorrectionType;
    after?: string;
    reason?: string;
    assistNotes?: string; // raw notes when the fill was AI-expanded
    citations?: Citation[]; // attach on fill (used by Ground → cited fill)
    ground?: { query: string; assetIds: string[]; locators: string[] };
    expectedVersion?: number; // the unit version the change was made against
  } | null;
  if (!body?.type || !TYPES.includes(body.type)) {
    return NextResponse.json(
      { error: `Field "type" must be one of: ${TYPES.join(", ")}` },
      { status: 400 }
    );
  }
  if (
    (body.type === "FILL_PLACEHOLDER" || body.type === "OVERRIDE_WRONG") &&
    typeof body.after !== "string"
  ) {
    return NextResponse.json(
      { error: `Field "after" (string) is required for ${body.type}` },
      { status: 400 }
    );
  }

  if (typeof body.expectedVersion === "number" && body.expectedVersion !== existing.version) {
    return NextResponse.json(
      {
        error: "This section changed after the draft was written (it was regenerated or edited). Ask for a new draft.",
        code: "stale_unit",
      },
      { status: 409 }
    );
  }
  const badCitation = citationProblem(doc?.sourceIds ?? [], body.citations, body.ground);
  if (badCitation) {
    return NextResponse.json({ error: badCitation, code: "invalid_citation" }, { status: 422 });
  }

  const before = existing.contentMd;
  const unit: Unit = { ...existing };
  // The approver is the server's record of an ACCEPT, never the client's; any other change ends it.
  delete unit.approvedBy;
  delete unit.approvedAt;

  // Citations attached to a fill (e.g. from Ground) replace the unit's
  // citations; the grounding provenance also lands on the event below.
  const groundCitations =
    Array.isArray(body.citations) && body.citations.length > 0
      ? body.citations
      : null;

  switch (body.type) {
    case "FILL_PLACEHOLDER":
      unit.contentMd = body.after as string;
      unit.status = "FILLED_CITED";
      unit.confidence = 1;
      if (groundCitations) unit.citations = groundCitations;
      break;
    case "OVERRIDE_WRONG":
      unit.contentMd = body.after as string;
      unit.status = "OVERRIDDEN";
      if (groundCitations) unit.citations = groundCitations;
      break;
    case "ACCEPT":
      unit.status = "APPROVED";
      delete unit.previousContentMd;
      delete unit.previousSkillRev;
      break;
    case "FLAG":
      unit.status = "NEEDS_VALIDATION";
      break;
  }

  unit.version = existing.version + 1;
  unit.updatedAt = new Date().toISOString();
  if (body.type === "ACCEPT") {
    unit.approvedBy = user.email;
    unit.approvedAt = unit.updatedAt;
  }
  upsertUnit(unit);
  await saveUnits(getDeps().units, [unit]);

  // Assist provenance (a fill or an override written from the notes): the
  // server stamps which model expanded them - the doc's model, same one
  // generation uses - never the client.
  const assistNotes =
    (body.type === "FILL_PLACEHOLDER" || body.type === "OVERRIDE_WRONG") &&
    typeof body.assistNotes === "string"
      ? body.assistNotes.trim()
      : "";

  const event: CorrectionEvent = {
    unitId: unit.id,
    actor: user.email, // the signed-in user, never the body's claim
    ts: unit.updatedAt,
    type: body.type,
    before,
    after:
      body.type === "FILL_PLACEHOLDER" || body.type === "OVERRIDE_WRONG"
        ? unit.contentMd
        : "",
    reason: body.reason,
    ...(assistNotes
      ? {
          assist: {
            notes: assistNotes,
            modelId: doc?.modelId ?? existing.modelId,
          },
        }
      : {}),
    ...(body.ground &&
    typeof body.ground.query === "string" &&
    Array.isArray(body.ground.assetIds)
      ? {
          ground: {
            query: body.ground.query,
            assetIds: body.ground.assetIds,
            locators: Array.isArray(body.ground.locators)
              ? body.ground.locators
              : [],
          },
        }
      : {}),
  };
  recordEvent(event);

  return NextResponse.json({ unit, event });
}
