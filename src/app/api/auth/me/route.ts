import { loginResponse } from "@/server/auth/login";
import { handle, json } from "@/server/http";

export const GET = handle({ auth: "required" }, async ({ principal, deps }) =>
  json(loginResponse(principal.user, principal.session, Boolean(deps.config.toolService))),
);
