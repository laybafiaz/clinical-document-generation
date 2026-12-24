import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import { documentReadDenied, isUser, requireAction } from "@/lib/server/sessionAuth";
import { principalFromRequest } from "@/server/auth/principal";
import { agentsBaseUrl } from "@/server/agents/client";
import { fetchPlan, notConfigured } from "@/server/agents/plan";
import { buildGenerationRequest, catalogLookup, checkPublished } from "@/server/agents/request";
import { resolveSubSkills } from "@/server/skills/subSkills";
import { getDeps } from "@/server/deps";
import { NO_LIBRARY_SOURCES, documentSources, noLibrarySourcesMessage } from "@/server/documents/agentGeneration";
import { HttpError } from "@/server/errors";

export const runtime = "nodejs";

// GET /api/documents/:id/plan - "How this document is built": the agents' own plan (POST /plan) of the run that
// generating this document would make. The same checks as POST /api/documents/:id/generate (docgen.generate, the
// document's author or an invited author), the same sources and the same request builder, so the plan is of the
// request the run sends.
//
//   200 the plan (server/agents/plan.ts Plan)
//   401/403 not signed in / not allowed; 404 unknown or another author's document not shared with the caller, or
//   skill_not_found
//   422 no_library_sources, or the web's own refusal of the request it built (before the agents are called)
//   502 agents_refused (the agents refused the request) or agents_plan (their answer is off-contract)
//   503 agents_not_configured (no AGENTS_URL) or agents_unavailable; 504 agents_timeout; 499 agents_aborted
//   500 plan_failed, anything else
//
// Every answer, the sign-in and access refusals included, is Cache-Control: no-store. Errors raised here are
// { error: { code, message, details? } }; sessionAuth's 401/403/404 keep their own { error } shape.
// Logs carry ids and counts only.

// The agents' origin as the generate route reads it, held to client.ts's rule (https, or http on the loopback).
function agentsOrigin(): string | null {
  const raw = (process.env.AGENTS_URL ?? process.env.DOCGEN_AGENTS_URL ?? "").trim().replace(/\/$/, "");
  return raw ? agentsBaseUrl({ AGENTS_URL: raw }) : null;
}

const NO_STORE = { "Cache-Control": "no-store" } as const;

// A response sessionAuth built (401, 403, 404), held to this route's no-store rule.
function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", NO_STORE["Cache-Control"]);
  return response;
}

function refusal(error: HttpError) {
  return NextResponse.json(
    { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } },
    { status: error.status, headers: NO_STORE }
  );
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireAction(req, "docgen.generate");
  if (!isUser(user)) return noStore(user);
  await ensureReady();
  const { id } = await params;
  const doc = store.docs.get(id);
  if (!doc) return refusal(new HttpError(404, "document_not_found", `Unknown document: ${id}`));
  const blocked = await documentReadDenied(user, doc.id, doc.owner);
  if (blocked) return noStore(blocked);

  try {
    const base = agentsOrigin();
    if (!base) throw notConfigured();
    const sources = documentSources(doc.sourceIds);
    if (!sources.docIds.length) throw new HttpError(422, NO_LIBRARY_SOURCES, noLibrarySourcesMessage(sources.demoIds));
    const deps = getDeps();
    const auth = await principalFromRequest(deps, req);
    if (!auth.ok) throw new HttpError(auth.status, auth.code, auth.message);
    const record = await deps.skills.get(doc.skillId);
    if (!record) throw new HttpError(404, "skill_not_found", "That skill is not in the skill library.");
    checkPublished(record);
    const { request, appName } = await buildGenerationRequest({
      skill: record,
      documentId: doc.id,
      sourceDocIds: sources.docIds,
      principal: auth.principal.user,
      correlationId: randomUUID(),
      catalog: catalogLookup(deps, auth.principal.user),
      subSkills: await resolveSubSkills(deps.skills, record, { test: false }),
    });
    const plan = await fetchPlan(request, appName, { baseUrl: base, signal: req.signal });
    return NextResponse.json(plan, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof HttpError) return refusal(error);
    console.error(JSON.stringify({ at: "documents.plan", documentId: doc.id, outcome: "failed", error: error instanceof Error ? error.name : typeof error }));
    return refusal(new HttpError(500, "plan_failed", "The plan of this document could not be read."));
  }
}
