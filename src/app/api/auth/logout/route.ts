import { sessionCookie } from "@/server/auth/session";
import { handle, noContent, withSetCookie } from "@/server/http";

// Sessions are signed cookies; ending one means expiring the cookie. The answer also clears the browser's cache for
// the site (Clear-Site-Data), so the page images the browser kept for the session go with it.
export const POST = handle({ auth: "optional" }, async ({ deps }) =>
  withSetCookie(noContent({ "Clear-Site-Data": '"cache"' }), sessionCookie(deps.config, null)),
);
