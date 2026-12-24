import { handle, json } from "@/server/http";
import { getSkillSession } from "@/server/skill-sessions/api";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await getSkillSession(deps, principal.user, params.sessionId)));
