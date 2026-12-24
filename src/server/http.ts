import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { principalFromRequest, type Principal } from "./auth/principal";
import { canDo, type Action } from "./auth/rbac";
import { sessionCookie } from "./auth/session";
import { getDeps, type Deps } from "./deps";
import { HttpError } from "./errors";
import { boundedBytes, boundedText, withTimeout } from "./limits";

export const MAX_JSON_BODY_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 55_000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const BASE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function json(value: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(value), {
    status: init.status ?? 200,
    headers: { ...BASE_HEADERS, "Content-Type": "application/json", ...init.headers },
  });
}

export function noContent(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 204, headers: { ...BASE_HEADERS, ...headers } });
}

export function withSetCookie(response: Response, cookie: string): Response {
  response.headers.append("Set-Cookie", cookie);
  return response;
}

export function errorResponse(error: HttpError, requestId: string): Response {
  const body = { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } };
  return json(body, { status: error.status, headers: { "X-Request-Id": requestId } });
}

// The destination the browser believes it is talking to. Next may build
// request.url from its internal hostname; the Host header (and the proxy's
// protocol) is what the browser used. X-Forwarded-Host is never trusted.
function requestDestination(request: Request): URL {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const forwarded = request.headers.get("x-forwarded-proto");
  const protocol = forwarded === "https" || forwarded === "http" ? `${forwarded}:` : url.protocol;
  if (!/[\s,/@\\?#]/.test(host)) {
    try {
      return new URL(`${protocol}//${host}`);
    } catch {
      // fall through to the refusal below
    }
  }
  throw new HttpError(403, "cross_origin", "This request must come from the application.");
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin || origin !== requestDestination(request).origin) {
    throw new HttpError(403, "cross_origin", "This request must come from the application.");
  }
}

async function readJson(request: Request): Promise<unknown> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "unsupported_media_type", "Send a JSON request.");
  }
  const text = await boundedText(request, MAX_JSON_BODY_BYTES);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "The request body is not valid JSON.");
  }
}

type Auth = "required" | "optional" | "none";

export interface HandleOptions<A extends Auth, B> {
  auth: A;
  // Any one of these actions grants access (checked against the persona).
  permission?: Action | Action[];
  body?: ZodType<B>;
  timeoutMs?: number;
}

export interface HandlerContext<A extends Auth, B> {
  request: Request;
  url: URL;
  params: Record<string, string>;
  principal: A extends "required" ? Principal : Principal | null;
  body: B;
  deps: Deps;
  requestId: string;
}

export type RouteHandler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;

// Every route goes through here, in this order: session → principal →
// permission → same-origin check for mutating methods → JSON body → the
// handler, under one timeout, with one error mapping and one log line.
export function handle<A extends Auth, B = undefined>(
  options: HandleOptions<A, B>,
  fn: (context: HandlerContext<A, B>) => Promise<Response>,
): RouteHandler {
  return async (request, context) => {
    const requestId = request.headers.get("x-request-id")?.slice(0, 128) || randomUUID();
    const started = Date.now();
    const url = new URL(request.url);
    // Assigned inside the awaited closure below; the type assertion keeps TypeScript from narrowing it to null for the finally block.
    let principal = null as Principal | null;
    let status = 500;
    let unexpectedError: string | undefined;
    let unexpectedStack: string | undefined;
    try {
      const response = await withTimeout(
        (async () => {
          const deps = getDeps();
          const params = context ? await context.params : {};
          if (options.auth !== "none") {
            const result = await principalFromRequest(deps, request);
            if (result.ok) principal = result.principal;
            else if (options.auth === "required") throw new HttpError(result.status, result.code, result.message, undefined, result.clearCookie);
          }
          if (options.permission) {
            const wanted = Array.isArray(options.permission) ? options.permission : [options.permission];
            const persona = principal?.user.persona ?? "";
            if (!principal) throw new HttpError(401, "not_authenticated", "Not signed in.");
            if (!wanted.some((action) => canDo(persona, action))) throw new HttpError(403, "forbidden", "Not allowed.");
          }
          if (!SAFE_METHODS.has(request.method)) assertSameOrigin(request);
          let body = undefined as B;
          if (options.body) {
            const parsed = options.body.safeParse(await readJson(request));
            if (!parsed.success) {
              const details = parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
              throw new HttpError(422, "invalid_request", "The request is not valid.", details);
            }
            body = parsed.data;
          }
          return fn({ request, url, params, principal: principal as HandlerContext<A, B>["principal"], body, deps, requestId });
        })(),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
      status = response.status;
      response.headers.set("X-Request-Id", requestId);
      return response;
    } catch (error) {
      const http = error instanceof HttpError ? error : new HttpError(500, "internal", "Something went wrong.");
      if (!(error instanceof HttpError)) {
        const name = error instanceof Error ? error.name : "Error";
        const message = error instanceof Error ? error.message : String(error);
        unexpectedError = `${name}: ${message}`;
        unexpectedStack = error instanceof Error ? error.stack : undefined;
      }
      status = http.status;
      const response = errorResponse(http, requestId);
      if (http.clearCookie) withSetCookie(response, sessionCookie(getDeps().config, null));
      return response;
    } finally {
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          requestId,
          method: request.method,
          path: url.pathname,
          status,
          principal: principal?.user.email ?? null,
          persona: principal?.user.persona ?? null,
          ms: Date.now() - started,
          ...(unexpectedError === undefined ? {} : { error: unexpectedError, stack: unexpectedStack }),
        }),
      );
    }
  };
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// A multipart body, buffered under a limit before it is parsed. A 25 MiB
// upload needs more than the 10 s JSON-body default on an ordinary link.
const UPLOAD_READ_DEADLINE_MS = 50_000;

export async function readForm(request: Request, maxBytes = MAX_UPLOAD_BYTES): Promise<FormData> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) throw new HttpError(415, "unsupported_media_type", "Send a multipart form.");
  const bytes = await boundedBytes(request, maxBytes, UPLOAD_READ_DEADLINE_MS);
  try {
    return await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData();
  } catch {
    throw new HttpError(400, "invalid_form", "The upload form could not be read.");
  }
}

// RFC 5987: every byte outside the unreserved set is percent-encoded.
function rfc5987(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function attachment(data: Uint8Array, filename: string): Response {
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: { ...BASE_HEADERS, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${rfc5987(filename)}` },
  });
}

// A file shown in place (a page image, a source PDF opened in the browser's viewer): its own content type,
// its length, the standard headers, and the document's own filename when it has one.
export function inlineFile(data: Uint8Array, contentType: string, filename?: string): Response {
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": contentType,
      "Content-Length": String(data.byteLength),
      ...(filename ? { "Content-Disposition": `inline; filename*=UTF-8''${rfc5987(filename)}` } : {}),
    },
  });
}
