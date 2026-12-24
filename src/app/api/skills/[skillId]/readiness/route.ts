import { handle, json } from "@/server/http";
import { skillReadinessReport } from "@/server/skills/service";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await skillReadinessReport(deps, principal.user, params.skillId)));
