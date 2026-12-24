import "server-only";
import { GoogleAuth } from "google-auth-library";
import { HttpError } from "@/server/errors";
import { boundedBytes } from "@/server/limits";
import { errorSchema, responseSchemas } from "@/shared/knowledge/v2/schemas";
import type { Tool, ToolRequest, ToolResponse } from "@/shared/knowledge/v2/types";
export interface SearchClient {
  call<T extends Tool>(tool: T, input: ToolRequest<T>, options?: { signal?: AbortSignal }): Promise<ToolResponse<T>>;
  asset(path: string, options?: { signal?: AbortSignal; ifNoneMatch?: string }): Promise<Response>;
}
export function serviceOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid search service origin");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Invalid search service origin");
  return url.origin;
}
export class SearchV2Client implements SearchClient {
  readonly baseUrl: string | null;
  private readonly audience: string | null;
  private readonly fetcher: typeof fetch;
  private readonly headers: (audience: string) => Promise<Record<string, string>>;
  constructor(options: {
    baseUrl: string | null;
    audience?: string | null;
    fetch?: typeof fetch;
    authHeaders?: (audience: string) => Promise<Record<string, string>>;
  }) {
    this.baseUrl = options.baseUrl ? serviceOrigin(options.baseUrl) : null;
    if (this.baseUrl?.includes("---") && !options.audience)
      throw new Error("Tagged search services require a canonical audience");
    this.audience = this.baseUrl?.startsWith("https:") ? serviceOrigin(options.audience || this.baseUrl) : null;
    this.fetcher = options.fetch ?? fetch;
    const auth = new GoogleAuth();
    this.headers =
      options.authHeaders ??
      (async (audience) => {
        const client = await auth.getIdTokenClient(audience);
        return { Authorization: `Bearer ${await client.idTokenProvider.fetchIdToken(audience)}` };
      });
  }
  private async request(path: string, init: RequestInit, signal?: AbortSignal, timeout = 30_000): Promise<Response> {
    if (!this.baseUrl) throw new HttpError(503, "unavailable", "Search service is not configured.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
      return await Promise.race([
        (async () => {
          const auth = this.audience ? await this.headers(this.audience) : {};
          if (controller.signal.aborted) throw new Error("Request cancelled");
          const response = await this.fetcher(`${this.baseUrl}${path}`, {
            ...init,
            headers: { ...init.headers, ...auth },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          });
          // Retain the deadline through bounded body consumption.
          const bytes = await boundedBytes(
            response,
            path.startsWith("/v2/tool/") ? 16 * 1024 * 1024 : 8 * 1024 * 1024,
            timeout,
          );
          return new Response([204, 205, 304].includes(response.status) ? null : new Uint8Array(bytes), {
            status: response.status,
            headers: response.headers,
          });
        })(),
        new Promise<never>((_, reject) => {
          if (controller.signal.aborted) reject(new Error("Request cancelled"));
          else
            controller.signal.addEventListener("abort", () => reject(new Error("Request cancelled")), { once: true });
        }),
      ]);
    } catch (error) {
      if (error instanceof HttpError)
        throw new HttpError(
          error.status === 413 ? 502 : error.status,
          "upstream_response",
          "Search service response exceeded its limits.",
        );
      throw new HttpError(
        controller.signal.aborted ? 504 : 503,
        controller.signal.aborted ? "timeout" : "unavailable",
        controller.signal.aborted ? "Search service timed out." : "Search service is unavailable.",
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  async call<T extends Tool>(
    tool: T,
    input: ToolRequest<T>,
    options: { signal?: AbortSignal } = {},
  ): Promise<ToolResponse<T>> {
    const response = await this.request(
      `/v2/tool/${tool}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      options.signal,
      tool === "answer" ? 110_000 : tool === "feedback" ? 10_000 : 30_000,
    );
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new HttpError(502, "invalid_response", "Search service returned invalid JSON.");
    }
    if (!response.ok) {
      const parsed = errorSchema.safeParse(value);
      if (!parsed.success) throw new HttpError(502, "invalid_response", "Search service returned an invalid error.");
      const code = parsed.data.error.code;
      throw new HttpError(
        [400, 403, 404, 503].includes(response.status) ? response.status : 502,
        code,
        response.status === 404 ? "Source resource not found." : "Search service could not complete this request.",
      );
    }
    const parsed = responseSchemas[tool].safeParse(value);
    if (!parsed.success)
      throw new HttpError(502, "invalid_response", "Search service returned an incompatible response.");
    // Each runtime guard is checked against its generated operation type.
    return parsed.data as ToolResponse<T>;
  }
  async asset(path: string, options: { signal?: AbortSignal; ifNoneMatch?: string } = {}): Promise<Response> {
    if (!/^\/v2\/(page|figure)\/[^/]+\/[^/]+$/.test(path) || /%2f|%5c|%2e|\.{2}/i.test(path))
      throw new HttpError(400, "invalid_asset", "Invalid source image address.");
    return this.request(
      path,
      { method: "GET", headers: options.ifNoneMatch ? { "If-None-Match": options.ifNoneMatch } : {} },
      options.signal,
    );
  }
}
