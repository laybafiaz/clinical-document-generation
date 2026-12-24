import { handle, json } from "@/server/http";
import { markAllRead } from "@/server/notifications/service";

export const POST = handle({ auth: "required" }, async ({ principal, deps }) => json(await markAllRead(deps, principal.user)));
