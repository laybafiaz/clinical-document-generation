import { describe, expect, it } from "vitest";
import {
  AgentsError,
  FIRST_BYTE_TIMEOUT_MS,
  OVERALL_TIMEOUT_MS,
  agentsBaseUrl,
  agentsClient,
  type AgentsClientOptions,
  type LogEntry,
} from "@/server/agents/client";
import { CONTRACT, type Envelope, type GenerationRequestInput } from "@/server/agents/contract";

// The client against a fake fetch: no network. The stream is ADK's server-sent events, each a JSON event whose
// customMetadata.docgen holds the contract's envelope, as services/docgen-agents/tests/test_server.py reads them.

const BASE = "https://run-docgen-agents-test.a.run.app";
const SECRET_EXPECTATION = "Summarise the confidential XY-1234 program.";
const SECRET_INPUT = "Applicant XY-1234 Ltd, 1 Synthetic Way";
// An opaque principal id, as request.ts agentPrincipalId makes it; the agents never get the e-mail.
const PRINCIPAL = "u_0123456789abcdef0123456789abcdef";

const request: GenerationRequestInput = {
  contractVersion: "1",
  documentType: "qcs_ez",
  documentId: "doc-XY-1234-001",
  skillId: "skill-xy-1234-qcs",
  skillVersion: "1.0",
  principal: { userId: PRINCIPAL, persona: "document-creator" },
  sections: [{ id: "background", heading: "1. Background", expectation: SECRET_EXPECTATION, sources: ["XY-1234-cmc"] }],
  sourceIds: ["XY-1234-cmc"],
  inputs: { applicant: SECRET_INPUT },
  correlationId: "corr-0001",
};
// The app request.ts agentAppFor routes qcs_ez to.
const RUN = { appName: "qcs_ez" };

const envelope = (seq: number, type: string, data: Record<string, unknown>) => ({
  contract: CONTRACT,
  version: "1",
  runId: "run-1",
  seq,
  type,
  agent: "orchestrator",
  correlationId: "corr-0001",
  data,
});
const unit = (seq: number) => envelope(seq, "unit", { index: seq - 1, total: 2, elapsedMs: 3, unit: { text: "x" } });
const done = (seq: number) =>
  envelope(seq, "done", { documentId: "doc-XY-1234-001", generated: 2, byStatus: { FILLED_CITED: 2 }, partial: false });
const adk = (docgen: unknown) => ({ id: "e", author: "orchestrator", customMetadata: { docgen } });
const sse = (events: unknown[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

// A body that sends `text` in chunks of `size` characters, then ends, or stalls when `stall` is set.
function body(text: string, { size = text.length || 1, stall = false } = {}): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at < bytes.length) {
        controller.enqueue(bytes.slice(at, at + size));
        at += size;
      } else if (!stall) controller.close();
      else return new Promise(() => undefined);
    },
  });
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function fakeFetch(run: (call: Call) => Response | Promise<Response>, close: () => Response = () => new Response(null, { status: 404 })) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return call.method === "DELETE" ? close() : run(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const streaming = (stream: ReadableStream<Uint8Array>) =>
  new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });

function client(fetchImpl: typeof fetch, extra: Partial<AgentsClientOptions> = {}) {
  const logs: LogEntry[] = [];
  const tokens: string[] = [];
  const agents = agentsClient({
    baseUrl: BASE,
    fetchImpl,
    idToken: async (audience) => {
      tokens.push(audience);
      return "Bearer test-token";
    },
    sessionId: () => "session-1",
    log: (entry) => logs.push(entry),
    ...extra,
  });
  return { agents, logs, tokens };
}

async function collect(stream: AsyncIterable<Envelope>): Promise<Envelope[]> {
  const out: Envelope[] = [];
  for await (const item of stream) out.push(item);
  return out;
}

async function failure(promise: Promise<unknown>): Promise<AgentsError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AgentsError);
    return error as AgentsError;
  }
  throw new Error("expected the run to fail");
}

describe("a generation run", () => {
  it("yields the contract's envelopes in order and ignores ADK's own events", async () => {
    const text = sse([{ id: "plain", author: "orchestrator", content: {} }, adk(unit(1)), adk(unit(2)), adk(done(3))]);
    const { fetchImpl } = fakeFetch(() => streaming(body(text, { size: 7 })));
    const { agents } = client(fetchImpl);
    const got = await collect(agents.generate(request, RUN));
    expect(got.map((e) => [e.seq, e.type])).toEqual([
      [1, "unit"],
      [2, "unit"],
      [3, "done"],
    ]);
  });

  it("posts the request as the run's one message, with the session in the path of the closing DELETE", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const { agents } = client(fetchImpl);
    await collect(agents.generate(request, RUN));
    const [run, close] = calls;
    expect(run).toMatchObject({ url: `${BASE}/run_sse`, method: "POST" });
    const sent = JSON.parse(run.body ?? "{}");
    expect(sent).toMatchObject({ appName: "qcs_ez", userId: PRINCIPAL, sessionId: "session-1", streaming: true });
    expect(sent.newMessage.role).toBe("user");
    expect(JSON.parse(sent.newMessage.parts[0].text)).toMatchObject({ documentId: "doc-XY-1234-001", correlationId: "corr-0001" });
    expect(close).toMatchObject({
      method: "DELETE",
      url: `${BASE}/apps/qcs_ez/users/${PRINCIPAL}/sessions/session-1`,
    });
  });

  it("runs a type with no agent of its own on the skill app, in the path and the body, under its own type", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const erd = { ...request, documentType: "docgen_web_erd" };
    await collect(client(fetchImpl).agents.generate(erd, { appName: "skill" }));
    const [run, close] = calls;
    const sent = JSON.parse(run.body ?? "{}");
    expect(sent.appName).toBe("skill");
    expect(JSON.parse(sent.newMessage.parts[0].text).documentType).toBe("docgen_web_erd");
    expect(close.url).toBe(`${BASE}/apps/skill/users/${PRINCIPAL}/sessions/session-1`);
  });

  it("refuses, before calling anything, any app other than the one the type is routed to", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const erd = { ...request, documentType: "docgen_web_erd" };
    const misrouted = [[request, "cpp"], [request, "qos"], [erd, "nco"], [request, ""], [request, "skill"]] as const;
    for (const [sent, appName] of misrouted) {
      const error = await failure(collect(client(fetchImpl).agents.generate(sent, { appName })));
      expect(error).toMatchObject({ status: 422, code: "invalid_agent_app" });
    }
    await expect(collect(client(fetchImpl).agents.generate(request, { appName: "qcs_ez" }))).resolves.toHaveLength(1);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("attaches the ID token for the service's URL to the run and the DELETE", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const { agents, tokens } = client(fetchImpl);
    await collect(agents.generate(request, RUN));
    expect(tokens).toEqual([BASE]);
    expect(calls.map((c) => c.headers.Authorization)).toEqual(["Bearer test-token", "Bearer test-token"]);
  });

  it("sends no token to a service on the loopback interface by default", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const agents = agentsClient({ baseUrl: "http://127.0.0.1:8020", fetchImpl, log: () => undefined });
    await collect(agents.generate(request, RUN));
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it("ends after an error envelope and yields it", async () => {
    const stop = envelope(2, "error", { code: "search_unavailable", message: "m", nextSectionId: "dosing" });
    const { fetchImpl } = fakeFetch(() => streaming(body(sse([adk(unit(1)), adk(stop), adk(unit(3))]))));
    const got = await collect(client(fetchImpl).agents.generate(request, RUN));
    expect(got.map((e) => e.type)).toEqual(["unit", "error"]);
  });

  it("ignores a DELETE that answers 404 or fails outright", async () => {
    const answered = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    await expect(collect(client(answered.fetchImpl).agents.generate(request, RUN))).resolves.toHaveLength(1);
    const failing = fakeFetch(
      () => streaming(body(sse([adk(done(1))]))),
      () => {
        throw new TypeError("fetch failed");
      },
    );
    await expect(collect(client(failing.fetchImpl).agents.generate(request, RUN))).resolves.toHaveLength(1);
  });
});

describe("a run the agents refuse or cannot serve", () => {
  it("maps a 422 refusal to a typed error with the agents' code and the correlation id", async () => {
    const refusal = { error: { code: "invalid_request", message: `sections.0: ${SECRET_EXPECTATION}` }, correlationId: "corr-0001" };
    const { fetchImpl, calls } = fakeFetch(() => new Response(JSON.stringify(refusal), { status: 422 }));
    const { agents, logs } = client(fetchImpl);
    const error = await failure(collect(agents.generate(request, RUN)));
    expect(error).toMatchObject({ status: 502, code: "agents_refused", agentCode: "invalid_request", correlationId: "corr-0001" });
    expect(error.message).not.toContain(SECRET_EXPECTATION);
    expect(JSON.stringify(logs)).not.toContain(SECRET_EXPECTATION);
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  it("maps a 400 for an unsupported type the same way", async () => {
    const refusal = { error: { code: "unsupported_document_type", message: "m" } };
    const { fetchImpl } = fakeFetch(() => new Response(JSON.stringify(refusal), { status: 400 }));
    const error = await failure(collect(client(fetchImpl).agents.generate(request, RUN)));
    expect(error).toMatchObject({ code: "agents_refused", agentCode: "unsupported_document_type" });
  });

  it("is agents_unavailable when AGENTS_URL is unset, without calling anything", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body("")));
    const error = await failure(collect(client(fetchImpl, { baseUrl: null }).agents.generate(request, RUN)));
    expect(error).toMatchObject({ status: 503, code: "agents_unavailable" });
    expect(calls).toHaveLength(0);
  });

  it("is agents_unavailable when the service answers 503 or no token can be had", async () => {
    const down = fakeFetch(() => new Response("busy", { status: 503 }));
    expect(await failure(collect(client(down.fetchImpl).agents.generate(request, RUN)))).toMatchObject({ code: "agents_unavailable" });
    const fine = fakeFetch(() => streaming(body(sse([adk(done(1))]))));
    const noToken = client(fine.fetchImpl, {
      idToken: async () => {
        throw new Error("no credentials");
      },
    });
    expect(await failure(collect(noToken.agents.generate(request, RUN)))).toMatchObject({ code: "agents_unavailable" });
  });

  it("refuses a request outside the contract before calling the service", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body("")));
    const bad = { ...request, correlationId: "corr\n0001" };
    await expect(collect(client(fetchImpl).agents.generate(bad, RUN))).rejects.toMatchObject({ code: "invalid_generation_request" });
    expect(calls).toHaveLength(0);
  });
});

describe("a stream that breaks the contract", () => {
  const broken = async (text: string) => {
    const { fetchImpl } = fakeFetch(() => streaming(body(text)));
    return failure(collect(client(fetchImpl).agents.generate(request, RUN)));
  };

  it("fails on an event that is not JSON", async () => {
    expect(await broken("data: {not json\n\n")).toMatchObject({ status: 502, code: "agents_stream" });
  });

  it("fails on ADK's own error event", async () => {
    expect(await broken(sse([{ error: "Traceback with content" }]))).toMatchObject({ code: "agents_stream" });
  });

  it("fails on an envelope the schema refuses", async () => {
    expect(await broken(sse([adk({ ...unit(1), contract: "other" })]))).toMatchObject({ code: "agents_stream" });
  });

  it("fails on a gap in seq", async () => {
    expect(await broken(sse([adk(unit(1)), adk(unit(3))]))).toMatchObject({ code: "agents_stream" });
  });

  it("fails on an envelope for another request", async () => {
    expect(await broken(sse([adk({ ...unit(1), correlationId: "corr-other" })]))).toMatchObject({ code: "agents_stream" });
  });

  it("fails when the stream ends before done", async () => {
    expect(await broken(sse([adk(unit(1))]))).toMatchObject({ code: "agents_stream" });
  });
});

describe("deadlines and cancellation", () => {
  it("gives up at 280 s overall, before Cloud Run's 300 s default ends the request, and at 60 s to the first byte", () => {
    expect(OVERALL_TIMEOUT_MS).toBe(280_000);
    expect(OVERALL_TIMEOUT_MS).toBeLessThan(300_000);
    expect(FIRST_BYTE_TIMEOUT_MS).toBe(60_000);
  });

  it("times out when the service never answers", async () => {
    const { fetchImpl } = fakeFetch(() => new Promise<Response>(() => undefined));
    const { agents } = client(fetchImpl, { firstByteTimeoutMs: 20 });
    expect(await failure(collect(agents.generate(request, RUN)))).toMatchObject({ status: 504, code: "agents_timeout" });
  });

  it("times out when the stream opens and sends nothing", async () => {
    const { fetchImpl } = fakeFetch(() => streaming(body("", { stall: true })));
    const { agents } = client(fetchImpl, { firstByteTimeoutMs: 20 });
    expect(await failure(collect(agents.generate(request, RUN)))).toMatchObject({ code: "agents_timeout" });
  });

  it("times out at the overall deadline even while events arrive", async () => {
    const { fetchImpl } = fakeFetch(() => streaming(body(sse([adk(unit(1))]), { stall: true })));
    const { agents } = client(fetchImpl, { overallTimeoutMs: 30 });
    expect(await failure(collect(agents.generate(request, RUN)))).toMatchObject({ code: "agents_timeout" });
  });

  it("stops when the caller aborts, and still closes the session", async () => {
    const { fetchImpl, calls } = fakeFetch(() => streaming(body(sse([adk(unit(1))]), { stall: true })));
    const controller = new AbortController();
    const got: Envelope[] = [];
    const run = (async () => {
      for await (const item of client(fetchImpl).agents.generate(request, { ...RUN, signal: controller.signal })) {
        got.push(item);
        controller.abort();
      }
    })();
    expect(await failure(run)).toMatchObject({ status: 499, code: "agents_aborted" });
    expect(got).toHaveLength(1);
    expect(calls.at(-1)?.method).toBe("DELETE");
  });
});

describe("the logs", () => {
  it("carry identifiers and never the request's content", async () => {
    const { fetchImpl } = fakeFetch(() => streaming(body(sse([adk(unit(1)), adk(unit(2)), adk(done(3))]))));
    const { agents, logs } = client(fetchImpl);
    await collect(agents.generate(request, RUN));
    const written = JSON.stringify(logs);
    expect(written).toContain("doc-XY-1234-001");
    expect(written).toContain("corr-0001");
    expect(written).toContain("run-1");
    for (const secret of [SECRET_EXPECTATION, SECRET_INPUT, "sarah.chen", "test-token"]) expect(written).not.toContain(secret);
  });
});

describe("AGENTS_URL", () => {
  it("is null when unset", () => {
    expect(agentsBaseUrl({})).toBeNull();
    expect(agentsBaseUrl({ AGENTS_URL: "  " })).toBeNull();
  });

  it("accepts an https origin and http on the loopback interface", () => {
    expect(agentsBaseUrl({ AGENTS_URL: `${BASE}/` })).toBe(BASE);
    expect(agentsBaseUrl({ AGENTS_URL: "http://127.0.0.1:8020" })).toBe("http://127.0.0.1:8020");
    expect(agentsBaseUrl({ AGENTS_URL: "http://localhost:8020" })).toBe("http://localhost:8020");
  });

  it("refuses plain http elsewhere, a path, credentials and a value that is not a URL", () => {
    for (const value of ["http://agents.example.com", `${BASE}/v1`, "https://user:pw@agents.example.com", "agents", `${BASE}?a=1`]) {
      expect(() => agentsBaseUrl({ AGENTS_URL: value })).toThrow(AgentsError);
    }
  });
});
