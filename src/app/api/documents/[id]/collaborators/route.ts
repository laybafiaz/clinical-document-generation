import { handle, json } from "@/server/http";
import { InviteAuthorRequest, inviteAuthor } from "@/server/documents/sharing";

export const runtime = "nodejs";

// Invite a Document Author to the whole document (no section_ids) or to chosen sections; inviting them again
// changes what they may write.
export const POST = handle({ auth: "required", body: InviteAuthorRequest }, async ({ principal, params, body, deps }) =>
  json(await inviteAuthor(deps, principal.user, params.id, body)),
);
