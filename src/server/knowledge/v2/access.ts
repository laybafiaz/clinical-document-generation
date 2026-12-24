import type { User } from "@/server/users/store";
import { HttpError } from "@/server/errors";
import { canonicalPersona, canPage } from "@/server/auth/rbac";
import type { Tool } from "@/shared/knowledge/v2/types";
export function requireKnowledgeAccess(user: User, _tool?: Tool): void {
  void _tool;
  if (user.status !== "active") throw new HttpError(403, "forbidden", "This account is not active.");
}
export function requireKnowledgePage(user: User, key: string): void {
  requireKnowledgeAccess(user);
  const persona = canonicalPersona(user.persona);
  if (!persona || !canPage(persona, key))
    throw new HttpError(403, "forbidden", "This page is not available to your role.");
}
