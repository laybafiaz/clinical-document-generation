import { DEMO_ACCOUNTS, passwordLoginEnabled } from "@/server/auth/demo";
import { aiMode } from "@/server/genai/mode";
import { handle, json } from "@/server/http";
import type { AuthConfig } from "@/shared/api/auth";

export const GET = handle({ auth: "none" }, async ({ deps }) => {
  const body: AuthConfig = {
    mode: deps.config.authMode,
    login_url: "/api/auth/login",
    logout_url: "/api/auth/logout",
    password_login: passwordLoginEnabled(deps.config),
    ai_mode: aiMode(deps.config.genaiProject),
    // Listed only for a local demo: dev sign-in with the default password, which the login page then fills in.
    ...(deps.config.authMode === "dev" && deps.config.demoPassword === "demo"
      ? { demo_accounts: DEMO_ACCOUNTS.filter((account) => account.status === "active").map(({ email, name, role }) => ({ email, name, role })) }
      : {}),
  };
  return json(body);
});
