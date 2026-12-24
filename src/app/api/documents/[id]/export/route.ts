import { ensureReady } from "@/lib/seed";
import { store, unitsForDoc } from "@/lib/store";
import { orderUnits } from "@/lib/render/documentHtml";
import { getDeps } from "@/server/deps";
import { exportRealDocument } from "@/server/render/documentExport";
import { HttpError } from "@/server/errors";
import { recordDocumentDownload } from "@/server/documents/download";
import {
  documentReadDenied,
  isUser,
  requireAction,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
): Promise<Response> {
  const user = await requireAction(req, "docgen.export");
  if (!isUser(user)) return user;
  await ensureReady();
  const { id } = await ctx.params;

  const doc = store.docs.get(id);
  if (!doc) {
    return Response.json({ error: `document ${id} not found` }, { status: 404 });
  }
  const blocked = await documentReadDenied(user, doc.id, doc.owner);
  if (blocked) return blocked;
  const skill = store.skills.get(doc.skillId);
  if (!skill) {
    return Response.json(
      { error: `skill ${doc.skillId} not found for document ${id}` },
      { status: 404 }
    );
  }

  // Word is the only export format: the image carries no browser to print PDF.
  const format = new URL(req.url).searchParams.get("format") ?? "docx";
  if (format !== "docx") {
    return Response.json(
      { error: "PDF export is not available. Export the document as Word instead." },
      { status: 400 }
    );
  }

  const units = orderUnits(unitsForDoc(doc.id), skill);
  try {
    const deps = getDeps();
    // Written into the template the document's skill version was published with, when it has one
    // (server/render/documentExport.ts); in the house style otherwise. X-Document-Template says which.
    const exported = await exportRealDocument(deps, doc, skill, units);
    const account = await deps.users.get(user.email);
    if (account) {
      try {
        await recordDocumentDownload(deps, account, id);
      } catch (error) {
        // Only a document with no saved row yet goes without an audit line; a refusal of a saved document is not
        // passed over, so an export never leaves the trail silently.
        const unsaved = error instanceof HttpError && error.status === 404 && !(await deps.documents.currentOf(id));
        if (!unsaved) throw error;
      }
    }
    return new Response(new Uint8Array(exported.data), {
      status: 200,
      headers: {
        "content-type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "content-disposition": `attachment; filename="${doc.id}.docx"`,
        "x-document-template": exported.template,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Word export failed: ${message}` }, { status: 500 });
  }
}
