import { handle, json } from "@/server/http";
import { SectionLocksRequest, setSectionLocks } from "@/server/documents/sharing";

export const runtime = "nodejs";

// The sections nobody but the document's author may change; the set sent replaces the one stored.
export const PUT = handle({ auth: "required", body: SectionLocksRequest }, async ({ principal, params, body, deps }) =>
  json(await setSectionLocks(deps, principal.user, params.id, body.section_ids)),
);
