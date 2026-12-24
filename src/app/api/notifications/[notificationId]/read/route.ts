import { handle, json } from "@/server/http";
import { markRead } from "@/server/notifications/service";

export const POST = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await markRead(deps, principal.user, params.notificationId)));
