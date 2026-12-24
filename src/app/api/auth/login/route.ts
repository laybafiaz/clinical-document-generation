import { loginResponse, signInWithPassword } from "@/server/auth/login";
import { signInError } from "@/server/auth/responses";
import { sessionCookie } from "@/server/auth/session";
import { handle, json, withSetCookie } from "@/server/http";
import { LoginRequest } from "@/shared/api/auth";

// E-mail + demo password. Available in dev mode, and in iap mode for the demo
// roster when DOCFORGE_IAP_DEMO_LOGIN=1.
export const POST = handle({ auth: "none", body: LoginRequest }, async ({ body, deps }) => {
  const result = await signInWithPassword(deps, body.email, body.password);
  if (!result.ok) throw signInError(result.code);
  return withSetCookie(
    json(loginResponse(result.user, result.session, Boolean(deps.config.toolService))),
    sessionCookie(deps.config, result.token),
  );
});
