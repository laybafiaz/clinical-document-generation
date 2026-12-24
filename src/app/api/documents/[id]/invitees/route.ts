import { handle, json } from "@/server/http";
import { inviteCandidates } from "@/server/documents/sharing";

export const runtime = "nodejs";

// Document Authors the document's author can invite, matching ?q= on name or email.
export const GET = handle({ auth: "required" }, async ({ principal, params, url, deps }) =>
  json({ users: await inviteCandidates(deps, principal.user, params.id, url.searchParams.get("q") ?? "") }),
);
