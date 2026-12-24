import "server-only";
import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { getDeps } from "@/server/deps";
import { principalFromRequest } from "@/server/auth/principal";
import { requireKnowledgePage } from "./access";
export async function knowledgePrincipal(key?: string) {
  const incoming = await headers();
  const deps = getDeps();
  const result = await principalFromRequest(deps, new Request("http://localhost/knowledge", { headers: incoming }));
  if (!result.ok) {
    if (result.status === 401) redirect("/login");
    forbidden();
  }
  if (key) {
    try {
      requireKnowledgePage(result.principal.user, key);
    } catch {
      forbidden();
    }
  }
  return result.principal;
}
