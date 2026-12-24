import { handle, json } from "@/server/http";
import { libraryEntryFor } from "@/server/library/catalogue";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) =>
  json(await libraryEntryFor(deps, principal.user, params.skillId)),
);
