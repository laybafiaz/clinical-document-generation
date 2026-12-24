import { nativeSources } from "../support/nativeSources";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as documentPlan } from "../../src/app/api/documents/[id]/plan/route";
import { cppPlan } from "../agents/planFixture";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

// GET /api/documents/:id/plan against a fake docgen-agents service on the loopback interface: a real HTTP server
// on 127.0.0.1 that answers POST /plan. No network beyond this machine.

const LIBRARY_DOC = "demo-sample-handling";

interface Received {
  path: string;
  authorization: string | undefined;
  body: { appName: string; userId: string; newMessage: { parts: { text: string }[] } };
}

let server: Server;
let origin = "";
const received: Received[] = [];
// The plan the agents answer for `planned` on `app`: the fixture, naming the request's document, type, skill
// version and app as plan.py plan_for does.
function planOf(planned: Record<string, unknown>, app: string) {
  const plan = cppPlan(String(planned.correlationId));
  return {
    ...plan,
    document: {
      ...plan.document,
      documentType: planned.documentType,
      documentId: planned.documentId,
      skillId: planned.skillId,
      skillRev: planned.skillVersion,
      app,
    },
  };
}

let answer: (planned: Record<string, unknown>, app: string) => { status: number; body: unknown } = (planned, app) => ({
  status: 200,
  body: planOf(planned, app),
});

const readAll = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (text += chunk));
    req.on("end", () => resolve(text));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = JSON.parse(await readAll(req));
    received.push({ path: req.url ?? "", authorization: req.headers.authorization, body });
    const planned = JSON.parse(body.newMessage.parts[0].text);
    const { status, body: reply } =
      req.url === "/plan" ? answer(planned, body.appName) : { status: 404, body: { detail: "Not Found" } };
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const saved = { AGENTS_URL: process.env.AGENTS_URL, DOCGEN_AGENTS_URL: process.env.DOCGEN_AGENTS_URL };

beforeEach(async () => {
  received.length = 0;
  answer = (planned, app) => ({ status: 200, body: planOf(planned, app) });
  delete process.env.DOCGEN_AGENTS_URL;
  process.env.AGENTS_URL = origin;
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  deps.searchV2 = nativeSources;
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "skill-xy-1234-cpp",
      name: "XY-1234 CPP",
      owner: roster.maya.email,
      status: "published",
      version: "1.0",
      document_type: "CPP",
      sections: [
        { name: "Background", content: "**Expectation:** Summarise the XY-1234 program." },
        { name: "Oral exposure", content: "**Expectation:** Describe XY-1234 exposure after oral dosing." },
      ],
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
});
afterEach(() => {
  setDeps(undefined);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function newDocument(sourceIds: string[] = [LIBRARY_DOC]): Promise<string> {
  const created = await createDocument(
    request("/api/documents", "POST", roster.cookie(roster.sarah), {
      skillId: "skill-xy-1234-cpp",
      title: "XY-1234 CPP",
      sourceIds,
      modelId: "gemini-3.1-flash-lite",
    }),
  );
  expect(created.status).toBe(201);
  return (await created.json()).doc.id as string;
}

const getPlan = (id: string, cookie: string) =>
  documentPlan(request(`/api/documents/${id}/plan`, "GET", cookie), { params: Promise.resolve({ id }) });

describe("GET /api/documents/:id/plan", () => {
  it("answers the agents' plan of the request the generate route would send", async () => {
    const id = await newDocument();
    const response = await getPlan(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const plan = await response.json();
    expect(plan).toMatchObject({
      contract: "docgen.plan",
      document: { agent: "cpp_document", documentId: id },
      counts: { sections: 4 },
    });

    expect(received).toHaveLength(1);
    const [call] = received;
    expect(call.path).toBe("/plan");
    // The loopback service gets no token, and the agents get an opaque principal, never the e-mail.
    expect(call.authorization).toBeUndefined();
    expect(call.body.appName).toBe("skill");
    expect(call.body.userId).toMatch(/^u_[0-9a-f]{32}$/);
    const sent = JSON.parse(call.body.newMessage.parts[0].text);
    expect(JSON.stringify(call.body)).not.toContain(roster.sarah.email);
    expect(sent).toMatchObject({
      documentType: "cpp",
      documentId: id,
      skillId: "skill-xy-1234-cpp",
      skillVersion: "1.0",
    });
    expect(sent.sections.map((section: { heading: string }) => section.heading)).toEqual([
      "1. Background",
      "2. Oral exposure",
    ]);
    expect(sent.sourceIds).toEqual([LIBRARY_DOC]);
    expect(plan.correlationId).toBe(sent.correlationId);
  });

  it("is 401 without a session and 403 for a persona that may not generate, neither cached", async () => {
    const id = await newDocument();
    const anonymous = await getPlan(id, "");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("cache-control")).toBe("no-store");
    const forbidden = await getPlan(id, roster.cookie(roster.maya));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("cache-control")).toBe("no-store");
    expect(received).toHaveLength(0);
  });

  it("is 404 for another author's document, and for a document that does not exist, neither cached", async () => {
    const id = await newDocument();
    const another = await getPlan(id, roster.cookie(roster.sam));
    expect(another.status).toBe(404);
    expect(another.headers.get("cache-control")).toBe("no-store");
    const missing = await getPlan("doc-XY-0000-missing", roster.cookie(roster.sarah));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect((await missing.json()).error.code).toBe("document_not_found");
    expect(received).toHaveLength(0);
  });

  it("is a typed 503 agents_not_configured when the web has no agents", async () => {
    const id = await newDocument();
    delete process.env.AGENTS_URL;
    const response = await getPlan(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatchObject({ code: "agents_not_configured" });
    expect(received).toHaveLength(0);
  });

  it("is 422 no_library_sources for a document with no Library source, as generation is", async () => {
    const id = await newDocument(["protocol"]);
    const response = await getPlan(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("no_library_sources");
    expect(received).toHaveLength(0);
  });

  it("passes the agents' refusal on as agents_refused with their code, never their message", async () => {
    answer = () => ({ status: 422, body: { error: { code: "invalid_request", message: "secret XY-1234 detail" } } });
    const id = await newDocument();
    const response = await getPlan(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "agents_refused", details: { agentCode: "invalid_request" } });
    expect(JSON.stringify(body)).not.toContain("secret XY-1234 detail");
  });

  it("is agents_plan when the agents answer outside the contract", async () => {
    answer = () => ({ status: 200, body: { contract: "docgen.plan", version: "1" } });
    const id = await newDocument();
    const response = await getPlan(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("agents_plan");
  });
});
