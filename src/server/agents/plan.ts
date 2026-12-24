import { randomUUID } from "node:crypto";
import { boundedText } from "../limits";
import {
  AgentsError,
  REFUSAL_STATUSES,
  agentsBaseUrl,
  authorization,
  checkedApp,
  defaultLog,
  googleIdToken,
  isLoopback,
  refusal,
  runBody,
  runControl,
  unavailable,
  whenStopped,
  type Call,
  type RunControl,
  type Fetch,
  type LogEntry,
  type TokenSource,
} from "./client";
import { Plan } from "../../shared/api/plan";
import { checkedRequest, type GenerationRequest, type GenerationRequestInput } from "./contract";

// The plan's schema is the wire type of GET /api/documents/:id/plan too, so it lives in shared/api/plan.ts, where the
// browser's view may read it; it is re-exported here for the server.
export * from "../../shared/api/plan";

// The web's side of POST /plan on the docgen-agents service (services/docgen-agents/shared/plan.py): what a run of
// the request would build, described without running it. The body is the one /run_sse takes, built the same way
// (client.ts runBody), sent with the same Cloud Run ID token and the same opaque principal; the agents answer 200
// with the plan, or refuse with the same 400/413/422 JSON as /run_sse. Nothing reaches a model, no session is
// opened, so this sends no closing DELETE.
//
// The plan is read from the agents' own document agent, so it cannot say a section goes to one sub-agent while the
// run sends it to another. Logs carry identifiers and counts only, never the plan's headings, keys or sources.

// DECIDED: one deadline for the whole answer. The plan costs the agents only an agent's configuration, so a slow
// answer is a sick service, not a long document.
export const PLAN_TIMEOUT_MS = 30_000;
// The largest plan read. A plan is a few hundred bytes a section; the contract allows MAX_SECTIONS sections.
const MAX_PLAN_BYTES = 2 * 1024 * 1024;

// --- the call ------------------------------------------------------------------------------------------------------

export interface PlanOptions {
  // The service's origin; omitted reads AGENTS_URL.
  baseUrl?: string | null;
  fetchImpl?: Fetch;
  // Omitted: googleIdToken for an https service, no token on the loopback interface.
  idToken?: TokenSource;
  timeoutMs?: number;
  sessionId?: () => string;
  log?: (entry: LogEntry) => void;
  signal?: AbortSignal;
}

export const notConfigured = () =>
  new AgentsError(503, "agents_not_configured", "The document agents are not configured (AGENTS_URL is unset).");

const AT = "agents/client.plan";

// The plan of `input` on `appName` (request.ts agentAppFor its documentType, as buildGenerationRequest returns it).
// Fails as the client does, with an AgentsError: agents_not_configured, agents_unavailable, agents_refused (the
// agents' code and the upstream status, never their message), agents_timeout, agents_aborted, or agents_plan for
// an answer that is not the contract's plan of this request.
export async function fetchPlan(input: GenerationRequestInput, appName: string, options: PlanOptions = {}): Promise<Plan> {
  const log = options.log ?? defaultLog;
  const request = checkedRequest(input);
  const app = checkedApp(appName, request.documentType);
  const base = options.baseUrl === undefined ? agentsBaseUrl() : options.baseUrl;
  if (!base) throw notConfigured();
  const idToken = options.idToken ?? (isLoopback(base) ? async () => null : googleIdToken);
  const call: Call = {
    base,
    fetchImpl: options.fetchImpl ?? fetch,
    authorization: await authorization(base, idToken),
    appName: app,
    userId: request.principal.userId,
    sessionId: (options.sessionId ?? randomUUID)(),
  };
  const ids = { documentId: request.documentId, correlationId: request.correlationId };
  const timeout = options.timeoutMs ?? PLAN_TIMEOUT_MS;
  const run = runControl(options.signal, timeout, timeout);
  try {
    const plan = await Promise.race([answer(call, request, run), whenStopped(run)]);
    log({
      at: AT,
      ...ids,
      outcome: "planned",
      sections: plan.counts.sections,
      subAgents: plan.counts.subAgents,
      needs: plan.counts.needs,
      unsupplied: plan.counts.unsupplied,
    });
    return plan;
  } catch (error) {
    const failure = run.stopped() ?? (error instanceof AgentsError ? error : unavailable());
    log({ at: AT, ...ids, outcome: failure.code, agentCode: failure.agentCode, upstreamStatus: failure.extra.upstreamStatus });
    throw failure;
  } finally {
    run.dispose();
  }
}

async function answer(call: Call, request: GenerationRequest, run: RunControl): Promise<Plan> {
  const { correlationId } = request;
  let response: Response;
  try {
    response = await call.fetchImpl(`${call.base}/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(call.authorization ? { Authorization: call.authorization } : {}),
      },
      body: runBody(call, request),
      signal: run.signal,
    });
  } catch (error) {
    throw run.stopped() ?? (error instanceof AgentsError ? error : unavailable());
  }
  run.received();
  if (REFUSAL_STATUSES.has(response.status)) throw await refusal(response, correlationId);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw unavailable(undefined, response.status);
  }
  let body: unknown;
  try {
    body = JSON.parse(await boundedText(response, MAX_PLAN_BYTES));
  } catch {
    throw run.stopped() ?? planError("The document agents' plan is not JSON, or is too large.");
  }
  const parsed = Plan.safeParse(body);
  if (!parsed.success) throw planError("The document agents sent a plan outside the contract.");
  if (parsed.data.correlationId !== correlationId) throw planError("The document agents' plan names another request.");
  if (!describes(parsed.data, request, call.appName)) throw planError("The document agents' plan describes another document.");
  return parsed.data;
}

// Whether the plan is of this request on this app: the same document, type and skill version, on the app it was
// asked of (plan.py plan_for echoes all five). The correlation id alone would let a plan of another document that
// reuses the id through.
function describes(plan: Plan, request: GenerationRequest, app: string): boolean {
  const { document } = plan;
  return (
    document.documentId === request.documentId &&
    document.documentType === request.documentType &&
    document.skillId === request.skillId &&
    document.skillRev === request.skillVersion &&
    document.app === app
  );
}

const planError = (message: string) => new AgentsError(502, "agents_plan", message);
