import { buildHome } from "@/server/home/build";
import { handle, json } from "@/server/http";

// Role-scoped landing data for the signed-in caller.
export const GET = handle({ auth: "required" }, async ({ principal, deps }) => json(await buildHome(deps, principal.user)));
