import { createSession } from "@/server/auth/session";
import type { Deps } from "@/server/deps";
import type { User } from "@/server/users/store";

export const ORIGIN = "http://localhost:3001";

const user = (email: string, name: string, persona: User["persona"], role: string, initials: string, status: User["status"] = "active"): User => ({ email, name, persona, role, initials, status, sub: "" });

// The roster the previous backend seeded, so test flows read like the product.
export async function seedRoster(deps: Deps) {
  const maya = user("maya.patel@example.com", "Maya Patel", "skills-creator", "Skills Creator", "MP");
  const sarah = user("sarah.chen@example.com", "Sarah Chen", "document-creator", "Document Author", "SC");
  const jordan = user("jordan.lee@example.com", "Jordan Lee", "business-admin", "Business Administrator", "JL");
  const alex = user("alex.rivera@example.com", "Alex Rivera", "administrator", "System Administrator", "AR");
  const sam = user("sam.nguyen@example.com", "Sam Nguyen", "document-creator", "Document Author", "SN");
  for (const account of [maya, sarah, jordan, alex, sam]) await deps.users.append(account, "seed");
  const cookie = (account: User) => `${deps.config.sessionCookieName}=${createSession(deps.config, account).token}`;
  return { maya, sarah, jordan, alex, sam, cookie };
}

export function request(path: string, method: string, cookie: string, body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const withParams = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
