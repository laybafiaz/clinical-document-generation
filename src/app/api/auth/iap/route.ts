import { loginResponse, signInWithIap } from "@/server/auth/login";
import { signInError } from "@/server/auth/responses";
import { sessionCookie } from "@/server/auth/session";
import { handle, json, withSetCookie } from "@/server/http";

// Exchange the load balancer's IAP assertion for a session. The login page
// calls this when demo personas are offered beside IAP; otherwise the proxy
// signs the IAP identity in automatically and the browser never calls it.
export const POST = handle({ auth: "none" }, async ({ request, deps }) => {
  const result = await signInWithIap(deps, request.headers.get("x-goog-iap-jwt-assertion"));
  if (!result.ok) throw signInError(result.code);
  return withSetCookie(
    json(loginResponse(result.user, result.session, Boolean(deps.config.toolService))),
    sessionCookie(deps.config, result.token),
  );
});
