import { NextResponse } from "next/server";
import type { DocumentMeta, ModelId, Unit } from "@/lib/types";
import { ensureReady } from "@/lib/seed";
import { putDoc, putSkill, store, unitsForDoc, upsertUnit } from "@/lib/store";
import { canvasSkillFromRecord, ensureCanvasDocument } from "@/server/documents/canvasSkill";
import { freshDocumentId } from "@/server/documents/ids";
import { checkedDocumentSources } from "@/server/documents/sources";
import { authorInstructions } from "@/server/agents/instructions";
import { catalogLookup } from "@/server/agents/request";
import { principalFromRequest } from "@/server/auth/principal";
import { getDeps } from "@/server/deps";
import { aiMode } from "@/server/genai/mode";
import { sharedDocumentIds } from "@/server/documents/sharing";
import { HttpError } from "@/server/errors";
import {
  canViewSkill,
  documentAccessDenied,
  isUser,
  requireAction,
  requirePage,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

const MODEL_IDS: ModelId[] = [
  "gemini-3.1-flash-lite",
  "claude-opus-4-8",
  "claude-fable-5", // picker-disabled placeholder until Model Garden enablement
  "claude-sonnet-5", // picker-disabled placeholder until Model Garden enablement
  "claude-opus-4-7", // picker-disabled placeholder until Model Garden enablement
  "gemini-3-pro-preview", // legacy: pre-3.1 clients/persisted docs
  "mock",
];

// The Library's catalog as the signed-in person reads it.
async function catalogFor(req: Request) {
  const deps = getDeps();
  const auth = await principalFromRequest(deps, req);
  if (!auth.ok) throw new HttpError(auth.status, auth.code, auth.message);
  return catalogLookup(deps, auth.principal.user);
}

// The error envelope the browser client reads (lib/client/transport.ts errorFromBody).
function refusal(error: HttpError) {
  return NextResponse.json(
    { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } },
    { status: error.status }
  );
}

// Create a document from a skill: one PENDING unit per skill section.
export async function POST(req: Request) {
  const user = await requireAction(req, "docgen.create");
  if (!isUser(user)) return user;
  await ensureReady();
  const body = (await req.json().catch(() => null)) as {
    skillId?: string;
    sourceIds?: string[];
    modelId?: string;
    sample?: boolean;
    title?: string;
    instructions?: unknown;
  } | null;

  if (!body?.skillId || !Array.isArray(body.sourceIds) || !body.modelId) {
    return NextResponse.json(
      { error: "Required fields: skillId, sourceIds[], modelId" },
      { status: 400 }
    );
  }
  if (!MODEL_IDS.includes(body.modelId as ModelId)) {
    return NextResponse.json(
      { error: `Unknown modelId: ${body.modelId}` },
      { status: 400 }
    );
  }

  let skill = store.skills.get(body.skillId);
  if (!skill) {
    const record = await getDeps().skills.get(body.skillId);
    if (!record) {
      return NextResponse.json(
        { error: `Unknown skill: ${body.skillId}` },
        { status: 404 }
      );
    }
    if ((record.status ?? "published") !== "published" && !(body.sample && canViewSkill(user, { status: record.status, owner: record.owner }))) {
      return NextResponse.json(
        { error: "Publish the skill before generating a document." },
        { status: 400 }
      );
    }
    skill = canvasSkillFromRecord(record);
    putSkill(skill);
  }
  const published = (skill.status ?? "published") === "published";
  if (!published && !(body.sample && canViewSkill(user, skill))) {
    return NextResponse.json(
      { error: "Publish the skill before generating a document." },
      { status: 400 }
    );
  }

  let sourceIds: string[];
  let instructions: string;
  try {
    // The creation chat's free text, for the document agents. Refused, never cut; never logged.
    instructions = authorInstructions(body.instructions);
    sourceIds = await checkedDocumentSources(body.sourceIds, () => catalogFor(req));
  } catch (err) {
    if (err instanceof HttpError) return refusal(err);
    throw err;
  }

  const deps = getDeps();
  // Random ids stay unique across restarts and instances; the checks are defence in depth.
  const docId = await freshDocumentId(async (id) => store.docs.has(id) || (await deps.documents.used(id)));
  const when = deps.now();
  const now = when.toISOString();

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const doc: DocumentMeta = {
    id: docId,
    skillId: skill.id,
    skillRev: skill.version,
    sourceIds,
    // In demo mode every section is written by the offline drafter, so the document says so, not the picker's model.
    modelId: aiMode(deps.config.genaiProject) === "demo" && process.env.MODEL_MODE !== "live" ? "mock" : (body.modelId as ModelId),
    createdAt: now,
    owner: user.email,
    ...(title ? { title } : {}),
    ...(instructions ? { instructions } : {}),
  };
  putDoc(doc);
  try {
    await deps.documents.record(
      {
        id: docId,
        title: title || skill.title,
        kicker: "DocGen",
        type: "Document",
        skill_id: skill.id,
        skill_version: skill.version,
        status: "draft",
        version: 0.1,
        access: "Project team",
        owner: user.email,
        updated_label: "Created",
        read_only: false,
        bootstrapped: false,
        audit: [{ at: "Created", at_iso: now, who: user.name || user.email, action: "Created" }],
        source_ids: doc.sourceIds,
        doc_gs_uri: "",
        ...(instructions ? { instructions } : {}),
      },
      when,
    );
  } catch (err) {
    console.error(JSON.stringify({ at: "documents.create.record", docId, error: err instanceof Error ? err.message : String(err) }));
  }

  const units: Unit[] = skill.sections.map((s) => ({
    id: `${docId}:${s.id}`,
    docId,
    sectionId: s.id,
    heading: s.heading,
    contentMd: "",
    citations: [],
    confidence: 0,
    status: "PENDING",
    modelId: doc.modelId,
    skillRev: skill.version,
    version: 0,
    updatedAt: now,
  }));
  for (const u of units) upsertUnit(u);

  return NextResponse.json({ doc, units }, { status: 201 });
}

// List documents for the dashboard - newest first, with a status roll-up.
export async function GET(req: Request) {
  const user = await requirePage(req, "documents");
  if (!isUser(user)) return user;
  await ensureReady();
  const shared = await sharedDocumentIds(getDeps(), user.email).catch(() => new Set<string>());
  const visible = (id: string, owner: string | undefined) => !documentAccessDenied(user, owner) || shared.has(id);
  try {
    const deps = getDeps();
    const missing = (await deps.documents.list()).filter((row) => !store.docs.has(row.id) && visible(row.id, row.owner));
    if (missing.length) {
      // One read for the documents being rebuilt, rather than one per document. When it fails nothing is rebuilt
      // (a blank, all-pending copy would stick until the next restart); the next request reads again.
      let units: Unit[] | null = null;
      try {
        units = await deps.units.current(missing.map((row) => row.id));
      } catch (err) {
        console.error(JSON.stringify({ at: "documents.units.read", count: missing.length, error: err instanceof Error ? err.message : String(err) }));
      }
      if (units) {
        const persisted = new Map<string, Unit[]>();
        for (const unit of units) persisted.set(unit.docId, [...(persisted.get(unit.docId) ?? []), unit]);
        for (const row of missing) await ensureCanvasDocument(row, persisted.get(row.id) ?? []);
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ at: "documents.list.hydrate", error: err instanceof Error ? err.message : String(err) }));
  }
  const docs = [...store.docs.values()]
    .filter((doc) => visible(doc.id, doc.owner))
    .sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
  const documents = docs.map((doc) => {
    const units = unitsForDoc(doc.id);
    const statusCounts: Record<string, number> = {};
    for (const u of units) {
      statusCounts[u.status] = (statusCounts[u.status] ?? 0) + 1;
    }
    return {
      doc,
      skillTitle: doc.title || store.skills.get(doc.skillId)?.title || doc.skillId,
      unitCount: units.length,
      statusCounts,
    };
  });
  return NextResponse.json({ documents });
}
