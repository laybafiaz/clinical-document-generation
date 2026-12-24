import { handle, json } from "@/server/http";
import { detailFor, submitSkillForReview } from "@/server/skills/service";

export const POST = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await detailFor(deps, await submitSkillForReview(deps, principal.user, params.skillId))));
