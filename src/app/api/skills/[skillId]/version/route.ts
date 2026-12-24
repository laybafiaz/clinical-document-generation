import { handle, json } from "@/server/http";
import { detailFor, openNewSkillVersion, viewerOf } from "@/server/skills/service";

export const POST = handle({ auth: "required" }, async ({ principal, params, deps }) =>
  json(await detailFor(deps, await openNewSkillVersion(deps, principal.user, params.skillId), viewerOf(principal.user))),
);
