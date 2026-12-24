import { handle, json } from "@/server/http";
import { recordDocumentDownload } from "@/server/documents/download";

export const runtime = "nodejs";

export const POST = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  const document = await recordDocumentDownload(deps, principal.user, params.id);
  const entry = document.audit.at(-1);
  return json({ id: document.id, version: document.version, audit: entry });
});
