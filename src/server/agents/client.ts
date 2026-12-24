import { randomUUID } from "node:crypto";
import { HttpError } from "../errors";
import { boundedBytes, boundedText } from "../limits";
import {
  checkedRequest,
  Envelope,
  EXTRACT_CONTRACT_VERSION,
  EXTRACT_MAX_BYTES,
  ExtractResponse,
  METADATA_KEY,
  RefusalBody,
  type ExtractMediaType,
  type GenerationRequest,
  type GenerationRequestInput,
} from "./contract";
import { AGENT_APPS, agentAppFor, type AgentApp } from "./request";

// The web's side of a call to the docgen-agents service (services/docgen-agents/README.md, "Request and events"),
// server to server with a Cloud Run ID token whose audience is the service's URL. One generation is one run: a
// fresh session id, one POST /run_sse whose stream is read as events, and a closing DELETE of the session. The
// agents create a missing session on the run and delete it when the run ends, so this sends no create call and
// takes any answer to the DELETE as fine.
//
// The stream yields the contract's envelopes (customMetadata.docgen) in order, each validated, and nothing else
// ADK sends. It ends after a done or an error envelope; a stream that ends before either, an event that is not
// the contract's, or a gap in seq is an error, so a caller never takes a partial stream for a whole one.
//
// Logs carry identifiers only (documentId, correlationId, runId, codes and statuses): never the request, a
// section, an input, an event's data or the text of an upstream answer.

export type Fetch = typeof fetch;
// The value of the Authorization header for a call to `audience`, or null to send none.
export type TokenSource = (audience: string) => Promise<string | null>;
export type LogEntry = Record<string, string | number | boolean | undefined>;

// DECIDED: the deadlines fit the agents' Cloud Run limit. The agents' Cloud Run service runs with the default
// request timeout, so a request to the agents ends at Cloud Run's 300 s default. The client gives up at 280 s,
// before Cloud Run cuts the stream, so the failure is the client's own typed timeout; a long document is split
// into runs that fit (request.ts planRuns), and a run that times out resumes from the last unit the web stored.
export const FIRST_BYTE_TIMEOUT_MS = 60_000;
export const OVERALL_TIMEOUT_MS = 280_000;
export const CLOSE_TIMEOUT_MS = 5_000;
// DECIDED: one extraction gets 65 s, from sending the file to reading the answer: the agents answer within 60 s
// (they stop reading at 55 s and say time_budget), and run one extraction at a time per instance.
export const EXTRACT_TIMEOUT_MS = 65_000;
// The largest answer read from /extract: its text (3,000,000 characters) and its images as base64.
const MAX_EXTRACT_RESPONSE_BYTES = 64 * 1024 * 1024;
// The agents' 422 codes for a file they will not read, kept by name.
const EXTRACT_REFUSALS: ReadonlySet<string> = new Set(["too_many_pages", "workbook_too_large", "unsupported_media_type", "media_type_mismatch", "encrypted", "unreadable_document"]);
// The largest single event read, and the largest refusal body read.
const MAX_EVENT_CHARS = 8 * 1024 * 1024;
const MAX_REFUSAL_BYTES = 64 * 1024;
// shared/http_gate.py answers a request it will not run with one of these, before the stream starts.
export const REFUSAL_STATUSES = new Set([400, 413, 422]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// A failure of a call to the agents. `code` is the web's; `agentCode` is the agents' own code when they refused
// the request, and `correlationId` the request's, when known.
export class AgentsError extends HttpError {
  constructor(
    status: number,
    code: string,
    message: string,
    public readonly extra: { agentCode?: string; correlationId?: string; upstreamStatus?: number } = {},
  ) {
    super(status, code, message, extra.agentCode ? { agentCode: extra.agentCode } : undefined);
    this.name = "AgentsError";
  }
  get agentCode(): string | undefined {
    return this.extra.agentCode;
  }
  get correlationId(): string | undefined {
    return this.extra.correlationId;
  }
}

export const unavailable = (message = "The document agents are not available.", upstreamStatus?: number) =>
  new AgentsError(503, "agents_unavailable", message, { upstreamStatus });
const broken = (message: string) => new AgentsError(502, "agents_stream", message);

// AGENTS_URL: an https URL, or http on the loopback interface for local development. Unset is null. Only the
// origin is kept; a URL with credentials, a path, a query or a fragment is refused rather than trimmed.
export function agentsBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = (env.AGENTS_URL ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw unavailable("AGENTS_URL is not a valid URL.");
  }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  const bare = !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
  if (!(url.protocol === "https:" || local) || !bare) {
    throw unavailable("AGENTS_URL must be an https origin, or http on 127.0.0.1 or localhost.");
  }
  return url.origin;
}

export const isLoopback = (base: string): boolean => LOOPBACK.has(new URL(base).hostname);

// The Cloud Run ID token from the runtime's credentials (the metadata server on Cloud Run), one client per
// audience; google-auth-library caches and refreshes the token itself. Loaded on first use only.
const idTokenClients = new Map<string, Promise<{ getRequestHeaders(): Promise<Headers> }>>();
export const googleIdToken: TokenSource = async (audience) => {
  let client = idTokenClients.get(audience);
  if (!client) {
    client = import("google-auth-library").then(({ GoogleAuth }) => new GoogleAuth().getIdTokenClient(audience));
    client.catch(() => idTokenClients.delete(audience));
    idTokenClients.set(audience, client);
  }
  return (await (await client).getRequestHeaders()).get("authorization");
};

export const defaultLog = (entry: LogEntry): void => console.log(JSON.stringify(entry));

export interface AgentsClientOptions {
  // The service's origin; omitted reads AGENTS_URL.
  baseUrl?: string | null;
  fetchImpl?: Fetch;
  // Omitted: googleIdToken for an https service, no token on the loopback interface.
  idToken?: TokenSource;
  firstByteTimeoutMs?: number;
  overallTimeoutMs?: number;
  sessionId?: () => string;
  extractTimeoutMs?: number;
  log?: (entry: LogEntry) => void;
}

export interface GenerateOptions {
  // The agents' app that runs the request: request.ts agentAppFor its documentType, as buildGenerationRequest
  // returns it. It names the ADK app and the session path; the request's documentType stays the skill's own type.
  appName: string;
  signal?: AbortSignal;
}

// One file sent to POST /extract; contract.ts ExtractResponse is the answer.
export interface ExtractInput {
  fileName: string;
  mediaType: ExtractMediaType;
  bytes: Uint8Array;
  correlationId?: string;
  options?: { images: boolean; renderPages: boolean };
}

// Why an extraction gave no result: the agents' refusals by name, the web's own refusal of a file over the cap
// before it is sent (too_large, as the agents' 413), and the transport's failures.
export type ExtractFailure =
  | "too_large"
  | "too_many_pages"
  | "workbook_too_large"
  | "unsupported_media_type"
  | "media_type_mismatch"
  | "encrypted"
  | "unreadable_document"
  | "refused"
  | "unavailable"
  | "timeout"
  | "aborted"
  | "invalid_response";

export type ExtractOutcome =
  | { ok: true; result: ExtractResponse }
  | { ok: false; code: ExtractFailure; upstreamStatus?: number; agentCode?: string };

export interface AgentsClient {
  generate(request: GenerationRequestInput, options: GenerateOptions): AsyncGenerator<Envelope, void, undefined>;
  // Optional, so a client that only generates (a test double) reads as one without extraction.
  extract?(input: ExtractInput, options?: { signal?: AbortSignal }): Promise<ExtractOutcome>;
}

// The app, held to the routing rule before any call: exactly the app agentAppFor chooses for the type. The agents
// refuse any other, including the `skill` app for a type that has its own, pre-registered agent, so a misrouted
// run never loses the type's own behaviour.
export function checkedApp(appName: string, documentType: string): AgentApp {
  const known = (AGENT_APPS as readonly string[]).includes(appName);
  if (!known || appName !== agentAppFor(documentType)) {
    throw new AgentsError(422, "invalid_agent_app", "No document agent of that name runs this document type.");
  }
  return appName as AgentApp;
}

// --- one run's deadlines ------------------------------------------------------------------------------------------

type Stop = "aborted" | "timeout";

export interface RunControl {
  signal: AbortSignal;
  received(): void;
  stopped(): AgentsError | null;
  dispose(): void;
}

// One AbortSignal for the run: the caller's signal, the first-byte deadline (cleared by the first chunk of the
// stream) and the overall deadline. stopped() says which of them ended the run, as the error to raise.
export function runControl(caller: AbortSignal | undefined, firstByteMs: number, overallMs: number): RunControl {
  const controller = new AbortController();
  let why: Stop | null = null;
  const stop = (reason: Stop) => {
    if (why) return;
    why = reason;
    controller.abort();
  };
  const onCaller = () => stop("aborted");
  if (caller?.aborted) stop("aborted");
  else caller?.addEventListener("abort", onCaller, { once: true });
  const overall = setTimeout(() => stop("timeout"), overallMs);
  let firstByte: ReturnType<typeof setTimeout> | undefined = setTimeout(() => stop("timeout"), firstByteMs);
  return {
    signal: controller.signal,
    received() {
      clearTimeout(firstByte);
      firstByte = undefined;
    },
    stopped() {
      if (why === "aborted") return new AgentsError(499, "agents_aborted", "The generation was cancelled.");
      if (why === "timeout") return new AgentsError(504, "agents_timeout", "The document agents did not answer in time.");
      return null;
    },
    dispose() {
      clearTimeout(overall);
      clearTimeout(firstByte);
      caller?.removeEventListener("abort", onCaller);
    },
  };
}

// A promise that rejects when the run is stopped, so a fetch that ignores its signal still gives way.
export function whenStopped(run: RunControl): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(run.stopped() ?? unavailable());
    if (run.signal.aborted) fail();
    else run.signal.addEventListener("abort", fail, { once: true });
  });
}

// --- the stream -------------------------------------------------------------------------------------------------

// The data of each server-sent event: its `data:` lines joined by newlines, dispatched at a blank line.
async function* sseData(body: ReadableStream<Uint8Array>, run: RunControl): AsyncGenerator<string> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  run.signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      run.received();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
      }
      if (buffer.length + data.reduce((n, item) => n + item.length, 0) > MAX_EVENT_CHARS) {
        throw broken("An event from the document agents is too large.");
      }
    }
    if (data.length) yield data.join("\n");
  } finally {
    run.signal.removeEventListener("abort", cancel);
    cancel();
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The contract's envelope in one ADK event, or null for an event that carries none. An event that is not JSON,
// ADK's own error event ({"error": ...}, sent when the run raised) or an envelope the schema refuses is an error.
export function envelopeIn(text: string): Envelope | null {
  let event: unknown;
  try {
    event = JSON.parse(text);
  } catch {
    throw broken("The document agents sent an event that is not JSON.");
  }
  if (!isObject(event)) throw broken("The document agents sent an event that is not an object.");
  if ("error" in event && !("customMetadata" in event)) throw broken("The document agents' run failed.");
  const metadata = event.customMetadata;
  if (!isObject(metadata) || !(METADATA_KEY in metadata)) return null;
  const parsed = Envelope.safeParse(metadata[METADATA_KEY]);
  if (!parsed.success) throw broken("The document agents sent an event outside the contract.");
  return parsed.data;
}

// Holds the stream to the contract's ordering: seq from 1 with no gaps, one runId, the request's correlationId.
function sequenced(correlationId: string) {
  let last = 0;
  let runId: string | undefined;
  return {
    check(envelope: Envelope): void {
      if (envelope.seq !== last + 1) throw broken(`The agents' stream skipped from event ${last} to ${envelope.seq}.`);
      if (runId !== undefined && envelope.runId !== runId) throw broken("The agents' stream changed run.");
      if (envelope.correlationId !== undefined && envelope.correlationId !== correlationId) {
        throw broken("The agents' stream names another request.");
      }
      last = envelope.seq;
      runId = envelope.runId;
    },
    get runId() {
      return runId;
    },
    get count() {
      return last;
    },
  };
}

// --- the calls --------------------------------------------------------------------------------------------------

export interface Call {
  base: string;
  fetchImpl: Fetch;
  authorization: string | null;
  appName: string;
  userId: string;
  sessionId: string;
}

const sessionPath = (call: Call): string =>
  `/apps/${encodeURIComponent(call.appName)}/users/${encodeURIComponent(call.userId)}/sessions/${encodeURIComponent(call.sessionId)}`;

const headers = (call: Call, json: boolean): Record<string, string> => ({
  ...(json ? { "Content-Type": "application/json", Accept: "text/event-stream" } : {}),
  ...(call.authorization ? { Authorization: call.authorization } : {}),
});

// The ADK RunAgentRequest: the generation request as the text of the run's one new message.
export function runBody(call: Call, request: GenerationRequest): string {
  return JSON.stringify({
    appName: call.appName,
    userId: call.userId,
    sessionId: call.sessionId,
    newMessage: { role: "user", parts: [{ text: JSON.stringify(request) }] },
    streaming: true,
  });
}

// A refusal before the stream: the agents' code and the request's correlationId, never the message or details.
export async function refusal(response: Response, correlationId: string): Promise<AgentsError> {
  let agentCode: string | undefined;
  try {
    const parsed = RefusalBody.safeParse(JSON.parse(await boundedText(response, MAX_REFUSAL_BYTES)));
    if (parsed.success) agentCode = parsed.data.error.code;
  } catch {
    // An unreadable body is still a refusal; it only lacks the agents' code.
  }
  return new AgentsError(502, "agents_refused", "The document agents refused the generation request.", {
    agentCode,
    correlationId,
    upstreamStatus: response.status,
  });
}

async function openRun(call: Call, request: GenerationRequest, run: RunControl): Promise<ReadableStream<Uint8Array>> {
  let response: Response;
  try {
    response = await Promise.race([
      call.fetchImpl(`${call.base}/run_sse`, {
        method: "POST",
        headers: headers(call, true),
        body: runBody(call, request),
        signal: run.signal,
      }),
      whenStopped(run),
    ]);
  } catch (error) {
    throw run.stopped() ?? (error instanceof AgentsError ? error : unavailable());
  }
  if (REFUSAL_STATUSES.has(response.status)) throw await refusal(response, request.correlationId);
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw unavailable(undefined, response.status);
  }
  return response.body;
}

// Best effort: the agents have already deleted the session when the run ended, so any answer, or none, is fine.
async function closeSession(call: Call): Promise<void> {
  try {
    const response = await call.fetchImpl(`${call.base}${sessionPath(call)}`, {
      method: "DELETE",
      headers: headers(call, false),
      signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Ignored, as above.
  }
}

export async function authorization(base: string, idToken: TokenSource): Promise<string | null> {
  try {
    return await idToken(base);
  } catch {
    throw unavailable("No identity token for the document agents.");
  }
}

// --- extraction -------------------------------------------------------------------------------------------------

// The answer to an ok /extract: read within the deadline and the cap, held to the contract, and naming the file and
// the type sent, so an answer for another file is never stored under this upload's id and title.
async function extracted(response: Response, input: ExtractInput, remainingMs: number): Promise<ExtractOutcome> {
  const upstreamStatus = response.status;
  let parsed: ReturnType<typeof ExtractResponse.safeParse>;
  try {
    const raw = await boundedBytes(response, MAX_EXTRACT_RESPONSE_BYTES, Math.max(1, remainingMs));
    parsed = ExtractResponse.safeParse(JSON.parse(raw.toString("utf8")));
  } catch (error) {
    if (error instanceof HttpError && error.status === 504) return { ok: false, code: "timeout", upstreamStatus };
    return { ok: false, code: "invalid_response", upstreamStatus };
  }
  if (!parsed.success || parsed.data.mediaType !== input.mediaType || parsed.data.fileName !== input.fileName) {
    return { ok: false, code: "invalid_response", upstreamStatus };
  }
  return { ok: true, result: parsed.data };
}

// A refusal or failure of /extract as a typed outcome: the agents' code, never their message or details.
async function extractRefusal(response: Response): Promise<ExtractOutcome> {
  const upstreamStatus = response.status;
  if (upstreamStatus === 413 || !REFUSAL_STATUSES.has(upstreamStatus)) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: upstreamStatus === 413 ? "too_large" : "unavailable", upstreamStatus };
  }
  let agentCode: string | undefined;
  try {
    const body = RefusalBody.safeParse(JSON.parse(await boundedText(response, MAX_REFUSAL_BYTES)));
    if (body.success) agentCode = body.data.error.code;
  } catch {
    // An unreadable body is still a refusal; it only lacks the agents' code.
  }
  const code = agentCode && EXTRACT_REFUSALS.has(agentCode) ? (agentCode as ExtractFailure) : "refused";
  return { ok: false, code, upstreamStatus, ...(agentCode ? { agentCode } : {}) };
}

// --- the client ---------------------------------------------------------------------------------------------------

export function agentsClient(options: AgentsClientOptions = {}): AgentsClient {
  const log = options.log ?? defaultLog;
  const at = "agents/client.generate";

  async function* stream(call: Call, request: GenerationRequest, run: RunControl) {
    const order = sequenced(request.correlationId);
    const ids = { documentId: request.documentId, correlationId: request.correlationId };
    try {
      for await (const text of sseData(await openRun(call, request, run), run)) {
        const envelope = envelopeIn(text);
        if (!envelope) continue;
        order.check(envelope);
        yield envelope;
        if (envelope.type === "done" || envelope.type === "error") {
          log({ at, ...ids, runId: order.runId, outcome: envelope.type, events: order.count });
          return;
        }
      }
      throw run.stopped() ?? broken("The agents' stream ended before the run was done.");
    } catch (error) {
      const failure = run.stopped() ?? (error instanceof HttpError ? error : broken("The agents' stream failed."));
      const extra = failure instanceof AgentsError ? failure.extra : {};
      log({ at, ...ids, runId: order.runId, outcome: failure.code, agentCode: extra.agentCode, upstreamStatus: extra.upstreamStatus });
      throw failure;
    }
  }

  // POST /extract with the same origin rule, identity token and deadline discipline as a run: one deadline over
  // the whole call, sending, the answer and reading it. Never throws; every failure is a typed ExtractOutcome.
  // Logs the correlationId, the outcome and counts, never the file's name, bytes or text.
  async function extract(input: ExtractInput, { signal }: { signal?: AbortSignal } = {}): Promise<ExtractOutcome> {
    const correlationId = input.correlationId ?? randomUUID();
    const started = Date.now();
    const done = (outcome: ExtractOutcome): ExtractOutcome => {
      const counts = outcome.ok
        ? { pages: outcome.result.pages, images: outcome.result.images.length, charts: outcome.result.charts.length, truncated: outcome.result.truncated, warnings: outcome.result.warnings.filter((code) => /^[a-z0-9_]{1,40}$/.test(code)).join(",") }
        : { agentCode: outcome.agentCode, upstreamStatus: outcome.upstreamStatus };
      log({ at: "agents/client.extract", correlationId, outcome: outcome.ok ? "done" : outcome.code, ...counts, ms: Date.now() - started });
      return outcome;
    };
    if (input.bytes.byteLength > EXTRACT_MAX_BYTES) return done({ ok: false, code: "too_large" });
    let base: string | null;
    let auth: string | null;
    try {
      base = options.baseUrl === undefined ? agentsBaseUrl() : options.baseUrl;
      if (!base) return done({ ok: false, code: "unavailable" });
      auth = await authorization(base, options.idToken ?? (isLoopback(base) ? async () => null : googleIdToken));
    } catch {
      return done({ ok: false, code: "unavailable" });
    }
    const timeoutMs = options.extractTimeoutMs ?? EXTRACT_TIMEOUT_MS;
    const run = runControl(signal, timeoutMs, timeoutMs);
    const stopped = (): ExtractOutcome | null => {
      const why = run.stopped();
      return why ? { ok: false, code: why.code === "agents_aborted" ? "aborted" : "timeout" } : null;
    };
    try {
      const body = JSON.stringify({
        contractVersion: EXTRACT_CONTRACT_VERSION,
        fileName: input.fileName,
        mediaType: input.mediaType,
        bytes: Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength).toString("base64"),
        correlationId,
        ...(input.options ? { options: input.options } : {}),
      });
      let response: Response;
      try {
        response = await Promise.race([
          (options.fetchImpl ?? fetch)(`${base}/extract`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", ...(auth ? { Authorization: auth } : {}) },
            body,
            signal: run.signal,
          }),
          whenStopped(run),
        ]);
      } catch {
        return done(stopped() ?? { ok: false, code: "unavailable" });
      }
      if (!response.ok) return done(await extractRefusal(response));
      const outcome = await Promise.race([extracted(response, input, timeoutMs - (Date.now() - started)), whenStopped(run)]).catch(() => null);
      return done(stopped() ?? outcome ?? { ok: false, code: "unavailable" });
    } finally {
      run.dispose();
    }
  }

  return {
    extract,
    async *generate(input, { appName, signal }) {
      const request = checkedRequest(input);
      const app = checkedApp(appName, request.documentType);
      const base = options.baseUrl === undefined ? agentsBaseUrl() : options.baseUrl;
      if (!base) throw unavailable("The document agents are not configured (AGENTS_URL is unset).");
      const idToken = options.idToken ?? (isLoopback(base) ? async () => null : googleIdToken);
      const call: Call = {
        base,
        fetchImpl: options.fetchImpl ?? fetch,
        authorization: await authorization(base, idToken),
        appName: app,
        userId: request.principal.userId,
        sessionId: (options.sessionId ?? randomUUID)(),
      };
      log({ at, documentId: request.documentId, correlationId: request.correlationId, outcome: "started" });
      const run = runControl(signal, options.firstByteTimeoutMs ?? FIRST_BYTE_TIMEOUT_MS, options.overallTimeoutMs ?? OVERALL_TIMEOUT_MS);
      try {
        yield* stream(call, request, run);
      } finally {
        run.dispose();
        await closeSession(call);
      }
    },
  };
}
