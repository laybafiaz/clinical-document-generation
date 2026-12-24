import "server-only";
import type { Deps } from "@/server/deps";
import type { User } from "@/server/users/store";
import { HttpError } from "@/server/errors";
import { tools, type ToolRequest } from "@/shared/knowledge/v2/types";
import { assembleSource } from "@/lib/knowledge/sections";
import { requireKnowledgeAccess } from "./access";
export async function listSourceDocuments(deps: Deps, user: User, input: ToolRequest<"documents"> = {}) {
  requireKnowledgeAccess(user);
  const version = await deps.searchV2.call("version", {});
  if (version.contract !== "search-contract-2" || !tools.every((t) => version.tools.includes(t)))
    throw new HttpError(502, "incompatible_service", "Search service does not support the required contract.");
  return (await deps.searchV2.call("documents", input)).documents;
}
export async function loadSourceDetail(deps: Deps, user: User, docId: string, signal?: AbortSignal) {
  const doc = (await listSourceDocuments(deps, user, { doc_ids: [docId] })).find((d) => d.doc_id === docId);
  if (!doc) throw new HttpError(404, "not_found", "Source resource not found.");
  return assembleSource(doc, deps.searchV2, signal);
}
export async function listFlaggedTables(deps: Deps, user: User, input: ToolRequest<"reviews"> = {}) {
  requireKnowledgeAccess(user);
  return (await deps.searchV2.call("reviews", input)).flagged;
}
export async function readFeedback(deps: Deps, user: User, input: ToolRequest<"reviews"> = {}) {
  requireKnowledgeAccess(user);
  return (await deps.searchV2.call("reviews", input)).feedback;
}
export async function submitFeedback(deps: Deps, user: User, input: Omit<ToolRequest<"feedback">, "user">) {
  requireKnowledgeAccess(user);
  return deps.searchV2.call("feedback", { ...input, user: user.email });
}
