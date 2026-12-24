import { handle, json, readForm } from "@/server/http";
import { listDocumentFiles, uploadDocumentFiles } from "@/server/documents/files";

export const runtime = "nodejs";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) =>
  json({ files: await listDocumentFiles(deps, principal.user, params.id) }),
);

// multipart/form-data: one or more `file` parts, and on_conflict (cancel | keep | replace; anything else is a 422)
// for a name in use. Uploads to one document are serialized per instance only: the object store has no generation
// precondition, so the name, duplicate and count checks hold across instances only at max-instances 1
// (server/documents/files.ts uploadDocumentFiles).
export const POST = handle({ auth: "required" }, async ({ request, principal, params, deps }) => {
  const form = await readForm(request);
  const uploads = await Promise.all(
    form
      .getAll("file")
      .filter((part): part is File => part instanceof File)
      .map(async (file) => ({ filename: file.name, data: new Uint8Array(await file.arrayBuffer()) })),
  );
  return json(await uploadDocumentFiles(deps, principal.user, params.id, uploads, form.get("on_conflict")));
});
