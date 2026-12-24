// An orchestration skill's test document with a section handed to a sub skill (DF-4), on the model path and
// through a fake document agents service (a loopback AGENTS_URL, with fetch replaced, so nothing leaves the process).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { SkillRecord } from "@/shared/api/skills";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { GET as listSkills } from "../../src/app/api/skills/route";
import { PATCH as updateSkill } from "../../src/app/api/skills/[skillId]/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let sent: GenerationRequest[];

beforeEach(async () => {
  sent = [];
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => {
  setDeps(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed(sub: Record<string, unknown> | null) {
  await deps.skills.append(
    SkillRecord.parse({
      id: "nco",
      name: "Nonclinical Overview",
      owner: roster.maya.email,
      version: "0.2",
      document_type: "Nonclinical Overview",
      description: "Writes a nonclinical overview.",
      instructions: "Cite every claim.",
      sections: [
        { name: "Background", content: "**Expectation:** Summarise the programme." },
        { name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: "pk-table" } },
      ],
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  if (!sub) return;
  await deps.skills.append(
    SkillRecord.parse({
      id: "pk-table",
      name: "PK Table",
      owner: roster.maya.email,
      skill_type: "sub",
      kind: "Section",
      version: "0.3",
      description: "Writes the PK table.",
      instructions: "Cmax and AUC per dose.",
      sections: [{ name: "PK table", content: "**Expectation:** One row per dose, with Cmax and AUC." }],
      ...sub,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
}

const post = (body: unknown) => iterate(request("/api/skills/nco/iterations", "POST", roster.cookie(roster.maya), body), withParams({ skillId: "nco" }));

const NEWLINE = String.fromCharCode(10);
describe("the model path", () => {
  it("tells the model the routed section follows the sub skill", async () => {
    await seed({});
    genai.script("## Background\n\nText.\n\n## PK table\n\nRows.");
    const response = await post({});
    expect(response.status).toBe(200);
    // The routing is skill rules, so it is in the system prompt (layer 2), not the user content.
    const request = genai.requests[0];
    const prompt = [request.systemInstruction, ...request.contents.map((part) => ("text" in part ? part.text : ""))].join(NEWLINE);
    expect(prompt).toContain('Section "2. PK table" is written by the sub skill "PK Table" (version 0.3). For that section, follow it:');
    expect(prompt).toContain("One row per dose, with Cmax and AUC.");
  });

  it("refuses a section whose sub skill is missing, before the model is called", async () => {
    await seed(null);
    const response = await post({});
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "sub_skill_unavailable", message: 'Section "2. PK table" names a sub skill that is not available to this skill.' });
    expect(genai.requests).toHaveLength(0);
  });
});

describe("saving a skill", () => {
  it("refuses a sub skill link that is not an id, naming the section", async () => {
    await seed({});
    const patch = (sub: string) =>
      updateSkill(
        request("/api/skills/nco", "PATCH", roster.cookie(roster.maya), { sections: [{ name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: sub } }] }),
        withParams({ skillId: "nco" }),
      );
    const refused = await patch("pk-table\nmore");
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toMatchObject({ code: "sub_skill_invalid", message: expect.stringContaining('Section "PK table": sub_skill must be a skill id') });
    expect((await patch("pk-table")).status).toBe(200);
  });
});

describe("the skill list", () => {
  it("says which skills are sub skills, for the section's picker", async () => {
    await seed({});
    const response = await listSkills(request("/api/skills", "GET", roster.cookie(roster.maya)));
    const rows = (await response.json()) as { id: string; skill_type: string }[];
    expect(rows.map((row) => [row.id, row.skill_type]).sort()).toEqual([
      ["nco", "orchestration"],
      ["pk-table", "sub"],
    ]);
  });
});

describe("the agents path", () => {
  const event = (run: GenerationRequest, seq: number, type: string, data: Record<string, unknown>, sectionId?: string) => ({
    contract: CONTRACT,
    version: "1",
    runId: "run-1",
    seq,
    type,
    agent: type === "unit" ? `${sectionId}_writer` : "orchestrator",
    ...(sectionId ? { sectionId } : {}),
    correlationId: run.correlationId,
    data,
  });
  const fakeAgents = (async (_url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
    const body = JSON.parse(String(init?.body)) as { newMessage: { parts: { text: string }[] } };
    const run = JSON.parse(body.newMessage.parts[0].text) as GenerationRequest;
    sent.push(run);
    const units = run.sections.map((section, index) =>
      event(run, index + 1, "unit", { index, total: run.sections.length, unit: { sectionId: section.id, heading: section.heading, contentMd: "Text.", status: "NEEDS_AUTHOR", citations: [] } }, section.id),
    );
    const done = event(run, units.length + 1, "done", { documentId: run.documentId, generated: units.length, byStatus: {}, partial: false, sample: true });
    const stream = [...units, done].map((item) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen: item } })}\n\n`).join("");
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;

  it("sends the routed section under the sub skill, with its revision and expectation", async () => {
    vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
    vi.stubGlobal("fetch", fakeAgents);
    for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
    await seed({});
    const response = await post({});
    expect(response.status).toBe(200);
    const [background, pk] = sent[0].sections;
    expect(background).not.toHaveProperty("skillId");
    expect(pk).toMatchObject({ id: "pk-table", skillId: "pk-table", skillRev: "0.3", expectation: "One row per dose, with Cmax and AUC.\n\nRules: Cmax and AUC per dose." });
  });
});
