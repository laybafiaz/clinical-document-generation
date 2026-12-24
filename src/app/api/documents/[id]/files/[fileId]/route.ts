import { attachment, handle, json } from "@/server/http";
import { downloadDocumentFile, removeDocumentFile } from "@/server/documents/files";

export const runtime = "nodejs";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  const { name, data } = await downloadDocumentFile(deps, principal.user, params.id, params.fileId);
  return attachment(data, name);
});

export const DELETE = handle({ auth: "required" }, async ({ principal, params, deps }) =>
  json({ files: await removeDocumentFile(deps, principal.user, params.id, params.fileId) }),
);
