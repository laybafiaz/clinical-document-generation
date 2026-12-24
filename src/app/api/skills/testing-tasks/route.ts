import { handle, json } from "@/server/http";
import { testingTasks } from "@/server/skills/service";

export const GET = handle({ auth: "required" }, async ({ principal, deps }) => json(await testingTasks(deps, principal.user)));
