import { describe, expect, it } from "vitest";
import type { LogEntry } from "@/server/agents/client";
import { SECTION_KINDS, type GenerationRequestInput } from "@/server/agents/contract";
import { PLAN_SECTION_KINDS, Plan, fetchPlan, type PlanOptions } from "@/server/agents/plan";
import { SOURCE, cppPlan } from "./planFixture";

// The web's POST /plan call against a fake fetch: no network. The answer is the agents' plan of the request
// (services/docgen-agents/shared/plan.py); refusals are /run_sse's.

const BASE = "https://run-docgen-agents-test.a.run.app";
const SECRET_EXPECTATION = "Summarise the confidential XY-1234 program.";
const SECRET_INPUT = "Applicant XY-1234 Ltd, 1 Synthetic Way";
const PRINCIPAL = "u_0123456789abcdef0123456789abcdef";

const request: GenerationRequestInput = {
  contractVersion: "1",
  documentType: "cpp",
  documentId: "doc-XY-1234-001",
  skillId: "skill-xy-1234-cpp",
  skillVersion: "1.0",
  principal: { userId: PRINCIPAL, persona: "document-creator" },
  sections: [{ id: "background", heading: "1. Background", expectation: SECRET_EXPECTATION, sources: [SOURCE] }],
  sourceIds: [SOURCE],
  inputs: { applicant: SECRET_INPUT },
  correlationId: "corr-plan-0001",
};

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function fakeFetch(answer: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const seen: Seen = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: { ...((init?.headers as Record<string, string>) ?? {}) },
      body: String(init?.body ?? ""),
    };
    calls.push(seen);
    return answer(seen);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function options(fetchImpl: typeof fetch, extra: Partial<PlanOptions> = {}) {
  const logs: LogEntry[] = [];
  const given: PlanOptions = {
    baseUrl: BASE,
    fetchImpl,
    idToken: async (audience) => `Bearer id-token-for:${audience}`,
    sessionId: () => "session-plan-1",
    log: (entry) => logs.push(entry),
    ...extra,
  };
  return { given, logs };
}

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { status: number; code: string; agentCode?: string; extra: { upstreamStatus?: number } };
  }
  throw new Error("expected a failure");
};

describe("the plan schema", () => {
  it("knows the same section kinds as the generation contract", () => {
    expect([...PLAN_SECTION_KINDS].sort()).toEqual([...SECTION_KINDS].sort());
  });

  it("parses a realistic plan of a type built from its skill", () => {
    const plan = Plan.parse(cppPlan());
    expect(plan.document.agent).toBe("cpp_document");
    expect(plan.subAgents.map((sub) => sub.name)).toEqual(["evidence_writer", "table_reader", "field_filler", "quality_checker"]);
    expect(plan.sections.map((section) => [section.id, section.subAgent])).toEqual([
      ["route", "field_filler"],
      ["active", "table_reader"],
      ["background", "evidence_writer"],
      ["oral", "evidence_writer"],
    ]);
    expect(plan.sections[3].condition).toEqual({ field: "route", values: ["oral", "nasogastric"], decidedBy: "author", inputKey: "route" });
    expect(plan.needs.find((need) => need.key === "strength")?.supplied).toBe(false);
  });

  it("tolerates fields the contract adds later, at every level", () => {
    const given = cppPlan("corr-plan-0001", { generatedBy: "later" });
    (given.document as Record<string, unknown>).extra = 1;
    (given.subAgents[0] as Record<string, unknown>).model = "none";
    (given.sections[0] as Record<string, unknown>).hint = "x";
    expect(Plan.safeParse(given).success).toBe(true);
  });

  it("refuses another contract, a missing field, an unknown kind or a section naming no listed sub-agent", () => {
    expect(Plan.safeParse(cppPlan("c", { contract: "docgen.run" })).success).toBe(false);
    expect(Plan.safeParse(cppPlan("c", { version: "2" })).success).toBe(false);
    const { counts: _counts, ...noCounts } = cppPlan();
    void _counts;
    expect(Plan.safeParse(noCounts).success).toBe(false);
    const oddKind = cppPlan();
    (oddKind.sections[0] as Record<string, unknown>).kind = "poem";
    expect(Plan.safeParse(oddKind).success).toBe(false);
    const stray = cppPlan();
    stray.sections[0].subAgent = "ghost_writer";
    expect(Plan.safeParse(stray).success).toBe(false);
    const decided = cppPlan();
    (decided.sections[3].condition as Record<string, unknown>).decidedBy = "luck";
    expect(Plan.safeParse(decided).success).toBe(false);
  });
});

describe("fetchPlan", () => {
  it("posts /run_sse's body to /plan with the ID token for the service and returns the plan", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(cppPlan()));
    const { given, logs } = options(fetchImpl);
    const plan = await fetchPlan(request, "skill", given);

    expect(plan.counts).toEqual({ sections: 4, subAgents: 4, needs: 2, unsupplied: 1 });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe(`${BASE}/plan`);
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe(`Bearer id-token-for:${BASE}`);
    expect(call.headers.Accept).toBe("application/json");
    const body = JSON.parse(call.body);
    expect(body).toMatchObject({ appName: "skill", userId: PRINCIPAL, sessionId: "session-plan-1", streaming: true });
    expect(JSON.parse(body.newMessage.parts[0].text)).toMatchObject({ documentType: "cpp", correlationId: "corr-plan-0001" });
    expect(logs).toEqual([
      expect.objectContaining({ at: "agents/client.plan", outcome: "planned", sections: 4, subAgents: 4, needs: 2, unsupplied: 1 }),
    ]);
  });

  it("never logs the plan's or the request's content", async () => {
    const { fetchImpl } = fakeFetch(() => json(cppPlan()));
    const { given, logs } = options(fetchImpl);
    await fetchPlan(request, "skill", given);
    const text = JSON.stringify(logs);
    for (const secret of [SECRET_EXPECTATION, SECRET_INPUT, "Oral exposure", "strength", "nasogastric", SOURCE]) {
      expect(text).not.toContain(secret);
    }
  });

  it("sends no token to a service on the loopback interface by default", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(cppPlan()));
    await fetchPlan(request, "skill", { baseUrl: "http://127.0.0.1:8020", fetchImpl, log: () => undefined });
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it("refuses, before calling anything, an app the type is not routed to", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(cppPlan()));
    const error = await failure(fetchPlan(request, "nco", options(fetchImpl).given));
    expect(error.code).toBe("invalid_agent_app");
    expect(calls).toHaveLength(0);
  });

  it("is agents_not_configured with no service URL, without calling anything", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(cppPlan()));
    const error = await failure(fetchPlan(request, "skill", options(fetchImpl, { baseUrl: null }).given));
    expect([error.status, error.code]).toEqual([503, "agents_not_configured"]);
    expect(calls).toHaveLength(0);
  });

  it("maps the agents' refusal to agents_refused with their code and status, never their message", async () => {
    for (const status of [400, 413, 422]) {
      const { fetchImpl } = fakeFetch(() =>
        json({ error: { code: "wrong_document_type", message: `secret ${SECRET_INPUT}` } }, status),
      );
      const { given, logs } = options(fetchImpl);
      const error = await failure(fetchPlan(request, "skill", given));
      expect([error.status, error.code, error.agentCode, error.extra.upstreamStatus]).toEqual([
        502,
        "agents_refused",
        "wrong_document_type",
        status,
      ]);
      expect(JSON.stringify(error)).not.toContain(SECRET_INPUT);
      expect(logs[0]).toMatchObject({ outcome: "agents_refused", agentCode: "wrong_document_type", upstreamStatus: status });
    }
  });

  it("is agents_unavailable for a server error or a failed connection", async () => {
    const down = fakeFetch(() => json({ error: { code: "internal", message: "x" } }, 500));
    expect(await failure(fetchPlan(request, "skill", options(down.fetchImpl).given))).toMatchObject({
      status: 503,
      code: "agents_unavailable",
    });
    const gone = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    expect((await failure(fetchPlan(request, "skill", options(gone.fetchImpl).given))).code).toBe("agents_unavailable");
  });

  it("is agents_plan for an answer outside the contract or for another request", async () => {
    const odd = fakeFetch(() => json({ contract: "docgen.plan" }));
    expect(await failure(fetchPlan(request, "skill", options(odd.fetchImpl).given))).toMatchObject({ status: 502, code: "agents_plan" });
    const text = fakeFetch(() => new Response("not json", { status: 200 }));
    expect((await failure(fetchPlan(request, "skill", options(text.fetchImpl).given))).code).toBe("agents_plan");
    const other = fakeFetch(() => json(cppPlan("corr-someone-else")));
    expect((await failure(fetchPlan(request, "skill", options(other.fetchImpl).given))).code).toBe("agents_plan");
  });

  it("is agents_plan for a plan of another document, type, skill version or app under this request's id", async () => {
    const base = cppPlan().document;
    const others = [
      { documentId: "doc-XY-1234-002" },
      { documentType: "ib" },
      { skillId: "skill-xy-1234-other" },
      { skillRev: "2.0" },
      { app: "ib" },
    ];
    for (const change of others) {
      const { fetchImpl } = fakeFetch(() => json(cppPlan("corr-plan-0001", { document: { ...base, ...change } })));
      const error = await failure(fetchPlan(request, "skill", options(fetchImpl).given));
      expect(error, JSON.stringify(change)).toMatchObject({ status: 502, code: "agents_plan" });
    }
  });

  it("times out as agents_timeout when the agents do not answer", async () => {
    const { fetchImpl } = fakeFetch(() => new Promise<Response>(() => undefined));
    const error = await failure(fetchPlan(request, "skill", options(fetchImpl, { timeoutMs: 20 }).given));
    expect([error.status, error.code]).toEqual([504, "agents_timeout"]);
  });

  it("times out as agents_timeout, not agents_plan, when the answer's body stalls after its headers", async () => {
    // A body that sends a first chunk and then nothing; it errors when the call's signal aborts, as fetch's does.
    const stalled = (signal: AbortSignal | null | undefined) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"contract":'));
            signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => stalled(init?.signal)) as typeof fetch;
    const { given, logs } = options(fetchImpl, { timeoutMs: 20 });
    const error = await failure(fetchPlan(request, "skill", given));
    expect([error.status, error.code]).toEqual([504, "agents_timeout"]);
    expect(logs[0]).toMatchObject({ outcome: "agents_timeout" });
    // And a body that ignores the signal altogether still gives way at the deadline.
    const deaf = (async () => stalled(undefined)) as typeof fetch;
    expect((await failure(fetchPlan(request, "skill", options(deaf, { timeoutMs: 20 }).given))).code).toBe("agents_timeout");
  });

  it("is agents_aborted when the caller gives up", async () => {
    const controller = new AbortController();
    const { fetchImpl } = fakeFetch(() => {
      controller.abort();
      return new Promise<Response>(() => undefined);
    });
    const error = await failure(fetchPlan(request, "skill", options(fetchImpl, { signal: controller.signal }).given));
    expect(error.code).toBe("agents_aborted");
  });
});
