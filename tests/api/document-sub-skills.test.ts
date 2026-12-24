// A real document of an orchestration skill whose section a sub skill writes (DF-4), through the generate route
// and a fake document agents service (a loopback AGENTS_URL, with fetch replaced, so nothing leaves the process),
// and the version pins recorded when the orchestration skill is published.
import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SUB_SKILL_NOTE } from "@/server/skills/subSkills";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { POST as generateDocument } from "../../src/app/api/documents/[id]/generate/route";
import { POST as decide } from "../../src/app/api/skills/[skillId]/decision/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

const LIBRARY_DOC = "demo-sample-handling";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let sent: GenerationRequest[];

const envelope = (run: GenerationRequest, seq: number, type: string, data: Record<string, unknown>) => ({
  contract: CONTRACT,
  version: "1",
  runId: "run-1",
  seq,
  type,
  agent: "orchestrator",
  correlationId: run.correlationId,
  data,
});

// Each unit carries its section's owner, as the agents' composer stamps it.
const fakeAgents = (async (_url: string | URL | Request, init?: RequestInit) => {
  if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
  const body = JSON.parse(String(init?.body)) as { newMessage: { parts: { text: string }[] } };
  const run = JSON.parse(body.newMessage.parts[0].text) as GenerationRequest;
  sent.push(run);
  const units = run.sections.map((section, index) =>
    envelope(run, index + 1, "unit", {
      index,
      total: run.sections.length,
      unit: { sectionId: section.id, heading: section.heading, contentMd: "Synthetic.", status: "NEEDS_AUTHOR", citations: [], ...(section.skillId ? { skillId: section.skillId, skillRev: section.skillRev } : {}) },
    }),
  );
  const done = envelope(run, units.length + 1, "done", { documentId: run.documentId, generated: units.length, byStatus: {}, partial: false });
  const stream = [...units, done].map((event) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen: event } })}\n\n`).join("");
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;

const subSkill = (fields: Record<string, unknown>) =>
  SkillRecord.parse({
    id: "pk-table",
    name: "PK Table",
    owner: roster.sam.email,
    skill_type: "sub",
    kind: "Section",
    description: "Writes the PK table.",
    instructions: "Cmax and AUC per dose.",
    sections: [{ name: "PK table", content: "**Expectation:** One row per dose, with Cmax and AUC." }],
    ...fields,
  });

const orchestrator = (fields: Record<string, unknown>) =>
  SkillRecord.parse({
    id: "nco",
    name: "Nonclinical Overview",
    owner: roster.maya.email,
    status: "published",
    version: "1.0",
    document_type: "Nonclinical Overview",
    description: "Writes a nonclinical overview.",
    sections: [
      { name: "Background", content: "**Expectation:** Summarise the programme." },
      { name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: "pk-table" } },
    ],
    ...fields,
  });

const save = (record: SkillRecord) => deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });

beforeEach(async () => {
  sent = [];
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  deps.searchV2 = nativeSources;
  setDeps(deps);
  vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
  vi.stubGlobal("fetch", fakeAgents);
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDeps(undefined);
});

async function generate() {
  const cookie = roster.cookie(roster.sarah);
  const created = await createDocument(request("/api/documents", "POST", cookie, { skillId: "nco", title: "NCO", sourceIds: [LIBRARY_DOC], modelId: "gemini-3.1-flash-lite" }));
  expect(created.status).toBe(201);
  const { doc } = await created.json();
  const response = await generateDocument(request(`/api/documents/${doc.id}/generate`, "POST", cookie, { sectionIds: ["background", "pk-table"] }), {
    params: Promise.resolve({ id: String(doc.id) }),
  });
  return response.text();
}

describe("a real document's routed section", () => {
  it("is written by the pinned sub skill version, even after its owner opens a new version, and its unit says whose", async () => {
    await save(subSkill({ status: "published", version: "1.0" }));
    await save(subSkill({ status: "draft", version: "1.1", instructions: "Changed rules." }));
    await save(orchestrator({ sub_skill_pins: { "pk-table": { skill_id: "pk-table", version: "1.0" } } }));
    const stream = await generate();
    expect(stream).toContain("event: done");
    const pk = sent[0].sections.find((section) => section.id === "pk-table");
    expect(pk).toMatchObject({ skillId: "pk-table", skillRev: "1.0", expectation: "One row per dose, with Cmax and AUC.\n\nRules: Cmax and AUC per dose." });
    expect(stream).toContain('"skillId":"pk-table"');
  });

  it("falls back to the section's heading with a fixed note, and the document is still written", async () => {
    await save(orchestrator({ sections: [
      { name: "Background", content: "**Expectation:** Summarise the programme." },
      { name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: "missing-skill" } },
    ] }));
    const stream = await generate();
    expect(stream).toContain("event: done");
    const pk = sent[0].sections.find((section) => section.id === "pk-table");
    expect(pk).toMatchObject({ expectation: 'Write the "PK table" section from the named sources only.', note: SUB_SKILL_NOTE });
    expect(pk).not.toHaveProperty("skillId");
  });
});

describe("publishing an orchestration skill", () => {
  it("pins each routed section to its sub skill's latest published version", async () => {
    await save(subSkill({ status: "published", version: "1.0" }));
    await save(subSkill({ status: "draft", version: "1.1" }));
    await save(orchestrator({ status: "needs-review", version: "0.4", testers: [{ email: roster.sarah.email, name: roster.sarah.name, status: "complete", verdict: "Passed" }] }));
    const response = await decide(request("/api/skills/nco/decision", "POST", roster.cookie(roster.jordan), { decision: "publish" }), withParams({ skillId: "nco" }));
    expect(response.status).toBe(200);
    expect((await deps.skills.get("nco"))?.sub_skill_pins).toEqual({ "pk-table": { skill_id: "pk-table", version: "1.0" } });
  });
});
