import { handle, json } from "@/server/http";
import { listNotifications } from "@/server/notifications/service";

export const GET = handle({ auth: "required" }, async ({ principal, deps }) => json(await listNotifications(deps, principal.user)));
