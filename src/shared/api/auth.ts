import { z } from "zod";

export const LoginRequest = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(256),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const UserOut = z.object({
  email: z.string(),
  name: z.string(),
  persona: z.string(),
  role: z.string(),
  initials: z.string(),
});

// Returned by login, iap and me. Field names are the ones the browser reads.
export const LoginResponse = z.object({
  user: UserOut,
  allowed_pages: z.array(z.string()),
  allowed_actions: z.array(z.string()),
  default_page: z.string(),
  // ISO-8601 UTC; lets the UI warn before the session drops mid-edit.
  expires_at: z.string(),
  // The CSRF token is echoed as X-CSRF-Token on unsafe requests.
  csrf: z.string(),
});
export type LoginResponse = z.infer<typeof LoginResponse>;

export const AuthConfig = z.object({
  mode: z.enum(["iap", "dev"]),
  login_url: z.string(),
  logout_url: z.string(),
  // Whether the e-mail + password form is offered.
  password_login: z.boolean(),
  // Which model the app uses (server/genai/mode.ts): "demo" means simulated offline replies.
  ai_mode: z.enum(["vertex", "key", "demo"]).optional(),
  // The demo personas, offered on the login page in dev mode while the demo password is the default.
  demo_accounts: z.array(z.object({ email: z.string(), name: z.string(), role: z.string() })).optional(),
});
export type AuthConfig = z.infer<typeof AuthConfig>;
