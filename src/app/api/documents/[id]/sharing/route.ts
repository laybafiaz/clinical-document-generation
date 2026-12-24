import { handle, json } from "@/server/http";
import { getSharing } from "@/server/documents/sharing";

export const runtime = "nodejs";

// Who writes this document: its invited authors, the locked sections, and what the caller may change.
export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await getSharing(deps, principal.user, params.id)));
