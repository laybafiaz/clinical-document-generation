import { handle, json } from "@/server/http";
import { skillHistory } from "@/server/skills/service";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await skillHistory(deps, principal.user, params.skillId)));
