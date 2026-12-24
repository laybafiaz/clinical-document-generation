import { handle, json } from "@/server/http";
import { readFeedback } from "@/server/skills/feedback";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await readFeedback(deps, principal.user, params.skillId)));
