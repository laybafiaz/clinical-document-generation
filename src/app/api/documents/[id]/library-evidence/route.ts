import { z } from "zod";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import { canPage } from "@/server/auth/rbac";
import { readSharing, roleOn } from "@/server/documents/sharing";
import { documentEvidence } from "@/server/documents/evidence";
import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";

export const runtime = "nodejs";

const EvidenceRequest = z.object({
  query: z.string().max(500).optional(),
  sectionId: z.string().max(200).optional(),
});

// Search the Library documents chosen as this document's sources for evidence a section can use. Without a
// query, the section's heading and expectation are the query. Read-only: the author picks what to use, and the
// unit's action route saves it with the citations. The document's author and its invited authors (DF-73) may
// search; anyone else gets 404, as GET /api/documents/:id says.
export const POST = handle(
  { auth: "required", permission: "docgen.generate", body: EvidenceRequest },
  async ({ principal, params, body, deps }) => {
    const { user } = principal;
    if (!canPage(user.persona, "knowledge")) throw new HttpError(403, "forbidden", "Not allowed to browse the library.");
    await ensureReady();
    const doc = store.docs.get(params.id);
    const role = doc ? roleOn(user, doc.owner ?? "", await readSharing(deps, doc.id)) : null;
    if (!doc || !role) throw new HttpError(404, "document_not_found", "Document not found.");

    const section = body.sectionId ? store.skills.get(doc.skillId)?.sections.find((s) => s.id === body.sectionId) : undefined;
    const query = body.query?.trim() || [section?.heading ?? "", section?.expectation ?? ""].join(" ").trim();
    if (!query) throw new HttpError(422, "missing_query", "Say what evidence to look for.");

    const evidence = await documentEvidence(deps, false, doc.sourceIds, query);
    return json({ query, evidence });
  },
);
