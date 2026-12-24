import { NextResponse } from "next/server";
import { documentSources } from "@/server/documents/agentGeneration";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import { getAdapter } from "@/lib/adapters";
import { sourcesFor } from "@/lib/sources";
import {
  sectionEditDenied,
  isUser,
  requireAction,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

const MAX_EVIDENCE = 10;
const MAX_EVIDENCE_TEXT = 4000;
const MAX_DRAFT = 20000;

type Evidence = { sourceId: string; locator: string; text: string };

const isEvidence = (value: unknown): value is Evidence => {
  const e = value as Partial<Evidence> | null;
  return (
    Boolean(e) &&
    typeof e?.sourceId === "string" &&
    typeof e.locator === "string" &&
    typeof e.text === "string" &&
    e.locator.length <= 300 &&
    e.text.length <= MAX_EVIDENCE_TEXT
  );
};

// AI-assisted fill. Expands the reviewer's rough notes into section-ready markdown by injecting
// them as an authoritative `author-notes` source excerpt and re-running the
// document's own model (doc.modelId) over the section. An optional `currentDraft`
// rides along as data to revise, and optional `evidence` (Library excerpts from
// the document's own sources) replaces the section's bundled sources. SSE frames:
//   event: delta      data: {"text":"..."}
//   event: expanded   data: {"contentMd":"...","note"?:"...","mock"?:true}
//   event: error      data: {"message":"..."}
// Pure draft endpoint - never writes to the store; only Save fill mutates the
// unit. The payload's citations/status/confidence are discarded: provenance
// lands on the correction event when the fill is saved.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ unitId: string }> }
) {
  const user = await requireAction(req, "docgen.regenerate");
  if (!isUser(user)) return user;
  await ensureReady();
  const { unitId: rawUnitId } = await params;
  const unitId = decodeURIComponent(rawUnitId); // ids contain ":"
  const unit = store.units.get(unitId);
  if (!unit) {
    return NextResponse.json(
      { error: `Unknown unit: ${unitId}` },
      { status: 404 }
    );
  }
  const doc = store.docs.get(unit.docId);
  const blocked = await sectionEditDenied(user, unit.docId, doc?.owner, unit.sectionId);
  if (blocked) return blocked;
  const skill = doc && store.skills.get(doc.skillId);
  if (!doc || !skill) {
    return NextResponse.json(
      { error: `Document or skill missing for unit ${unitId}` },
      { status: 500 }
    );
  }
  const section = skill.sections.find((s) => s.id === unit.sectionId);
  if (!section) {
    return NextResponse.json(
      { error: "Section no longer present in the current skill revision" },
      { status: 409 }
    );
  }

  const body = (await req.json().catch(() => null)) as {
    notes?: string;
    currentDraft?: unknown;
    evidence?: unknown;
  } | null;
  const notes = typeof body?.notes === "string" ? body.notes.trim() : "";
  if (!notes) {
    return NextResponse.json(
      { error: 'Field "notes" (non-empty string) is required' },
      { status: 400 }
    );
  }
  const currentDraft = typeof body?.currentDraft === "string" ? body.currentDraft.trim() : "";
  if (currentDraft.length > MAX_DRAFT) {
    return NextResponse.json(
      { error: `Field "currentDraft" is longer than ${MAX_DRAFT} characters`, code: "invalid_request" },
      { status: 422 }
    );
  }
  const evidence = body?.evidence;
  if (evidence !== undefined && (!Array.isArray(evidence) || evidence.length > MAX_EVIDENCE || !evidence.every(isEvidence))) {
    return NextResponse.json(
      {
        error: `Field "evidence" must be a list of at most ${MAX_EVIDENCE} excerpts with sourceId, locator and text`,
        code: "invalid_request",
      },
      { status: 422 }
    );
  }
  if (evidence?.length) {
    const libraryIds = new Set(documentSources(doc.sourceIds).docIds);
    const outside = evidence.find((e) => !libraryIds.has(e.sourceId));
    if (outside) {
      return NextResponse.json(
        { error: `Evidence from ${JSON.stringify(outside.sourceId)} is not one of this document's Library sources`, code: "invalid_evidence" },
        { status: 422 }
      );
    }
  }

  const adapter = getAdapter(doc.modelId);
  const args = {
    section,
    // Reviewer notes lead as the authoritative excerpt. Grounded rewrites use
    // only the chosen Library evidence; otherwise the section's normal sources
    // follow so the model can still ground surrounding context.
    sourceExcerpts: [
      { sourceId: "author-notes", text: notes },
      ...(currentDraft ? [{ sourceId: "current-draft", text: currentDraft }] : []),
      ...(evidence?.length
        ? evidence.map((e) => ({ sourceId: e.sourceId, text: `${e.locator}\n${e.text}` }))
        : sourcesFor(section.sources).map((s) => ({
            sourceId: s.id,
            text: s.text,
          }))),
    ],
    docTitle: skill.title,
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Same disconnect discipline as the generate route: a closed controller
      // must not poison the adapter's onDelta.
      let clientGone = false;
      const send = (event: string, data: unknown) => {
        if (clientGone) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          clientGone = true;
        }
      };

      try {
        const payload = await adapter.generateStream(args, (text) =>
          send("delta", { text })
        );
        send("expanded", {
          contentMd: payload.contentMd,
          ...(payload.note ? { note: payload.note } : {}),
          ...(adapter.id === "mock" ? { mock: true } : {}),
        });
      } catch (err) {
        send("error", {
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (!clientGone) {
          try {
            controller.close();
          } catch {
            /* already closed by the client */
          }
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
