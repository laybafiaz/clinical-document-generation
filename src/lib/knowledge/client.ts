import { responseSchemas } from "@/shared/knowledge/v2/schemas";
import type { Tool, ToolRequest, ToolResponse } from "@/shared/knowledge/v2/types";
import { UNAUTHENTICATED_EVENT } from "@/lib/client/backend";
export class KnowledgeError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}
export const knowledgeClient = {
  async call<T extends Tool>(
    tool: T,
    input: ToolRequest<T>,
    options: { signal?: AbortSignal } = {},
  ): Promise<ToolResponse<T>> {
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(tool === "answer" ? 125_000 : 40_000)])
      : AbortSignal.timeout(tool === "answer" ? 125_000 : 40_000);
    const response = await fetch(`/api/knowledge/${tool}`, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    if (response.status === 401) window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new KnowledgeError(
        response.status,
        "Source service could not complete this request.",
        typeof error?.error?.code === "string" ? error.error.code : undefined,
      );
    }
    const parsed = responseSchemas[tool].safeParse(await response.json());
    if (!parsed.success) throw new KnowledgeError(502, "Source service returned an incompatible response.");
    return parsed.data as ToolResponse<T>;
  },
};
export const sourcePageUrl = (docId: string, page: number) =>
  `/api/knowledge/assets/pages/${encodeURIComponent(docId)}/${page}`;
export const sourceFigureUrl = (docId: string, name: string) =>
  `/api/knowledge/assets/figures/${encodeURIComponent(docId)}/${encodeURIComponent(name)}`;
