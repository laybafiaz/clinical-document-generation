import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";
import { detailFor, restoreSkill, viewerOf } from "@/server/skills/service";

export const POST = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  if (!/^\d+$/.test(params.version)) throw new HttpError(422, "invalid_version", "The version must be a whole number.");
  const skill = await restoreSkill(deps, principal.user, params.skillId, Number(params.version));
  return json(await detailFor(deps, skill, viewerOf(principal.user)));
});
