// An SME tester tests blind (DF-12): nothing of the creator's but the skill reaches them. Not the documents the
// creator uploaded, not the test documents the creator generated, not the chat, not the document attached to the
// publication request, and none of it through any route the tester can call, nor in what the model is sent for a
// tester's run or a tester's questions. This test seeds every one of those and asserts the words never come back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { addFile } from "@/server/skills/files";
import { SkillComment, SkillIteration, SkillRecord } from "@/shared/api/skills";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { GET as testingTasks } from "../../src/app/api/skills/testing-tasks/route";
import { GET as testRun } from "../../src/app/api/skills/[skillId]/test-run/route";
import { POST as questions } from "../../src/app/api/skills/[skillId]/test-run/questions/route";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { GET as downloadFile } from "../../src/app/api/skills/[skillId]/files/[fileId]/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

// Every word below is the creator's (or another tester's) and must never reach Sarah.
const CREATOR_WORDS = [
  "creator-uspi.pdf", "CREATOR INPUT TEXT",
  "creator-template.md", "CREATOR TEMPLATE TEXT",
  "creator-example.md", "CREATOR EXAMPLE TEXT",
  "CREATOR DOCUMENT TEXT", "creator test case", "creator-doc-9f",
  "CHAT SECRET",
  "sub-secret.pdf",
  "SAM DOCUMENT TEXT", "sam-input.md",
];

const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai, now: () => new Date("2026-10-08T12:00:00Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
  vi.spyOn(console, "log").mockImplementation(() => undefined);

  // The package sub skill, with a file of its own and a document list in its skill.md.
  await deps.skills.append(
    SkillRecord.parse({
      id: "s1-pk", name: "S1 - PK table", owner: roster.maya.email, skill_type: "sub", kind: "Section", part_of: "s1", status: "draft",
      instructions: "One row per dose.",
      sections: [{ name: "PK table", content: "**Expectation:** Tabulate exposure." }],
      files: [{ id: "sf1", name: "sub-secret.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }],
      skill_markdown: "---\nid: s1-pk\n---\n## Purpose\n\nWrites the PK table.\n\n## Documents\n\n- sub-secret.pdf\n",
    }),
    [], { writeKind: "manual_save", createdBy: "" },
  );

  let skill = SkillRecord.parse({
    id: "s1", name: "S1", owner: roster.maya.email, status: "mvp-review", description: "Writes a dose brief.", instructions: "Keep a dose table.",
    testers: [{ email: roster.sarah.email, name: roster.sarah.name }, { email: roster.sam.email, name: roster.sam.name }],
    sections: [
      { name: "Summary", content: "**Expectation:** Summarise the study." },
      { name: "PK table", content: "", metadata: { sub_skill: "s1-pk" } },
    ],
    publication_document: "creator-doc-9f",
    skill_markdown:
      "---\nid: s1\n---\n## Purpose\n\nWrites a dose brief.\n\n## 1. Summary {#summary}\n\n**Expectation:** Summarise the study.\n\n" +
      "## 2. PK table {#pk-table}\n\nWritten by the sub skill `s1-pk`: its expectation, sources and rules apply to this section.\n\n" +
      "## Documents\n\n- creator-uspi.pdf\n- creator-template.md\n",
  });
  const add = (filename: string, text: string, kind: string, stage: string, uploadedBy: string) =>
    addFile(deps, skill, { filename, data: bytes(text), kind, stage, uploadedBy, onConflict: "cancel" });
  skill = await add("creator-uspi.pdf", "CREATOR INPUT TEXT", "reference", "creation", roster.maya.email);
  skill = await add("creator-template.md", "CREATOR TEMPLATE TEXT", "template", "creation", roster.maya.email);
  skill = await add("creator-example.md", "CREATOR EXAMPLE TEXT", "output", "creation", roster.maya.email);
  skill = await add("sarah-input.md", "SARAH INPUT TEXT", "test-input", "testing", roster.sarah.email);
  skill = await add("sam-input.md", "SAM INPUT TEXT", "test-input", "testing", roster.sam.email);
  skill.iterations = [
    { id: "creator-doc-9f", output: "# Brief\n\nCREATOR DOCUMENT TEXT", input_files: ["creator-uspi.pdf", "creator-template.md"], test_inputs: "creator test case", template: "creator-template.md", generated_by: "", model: "gemini-2.5-pro" },
    { id: "sam-doc-3a", output: "# Brief\n\nSAM DOCUMENT TEXT", input_files: ["sam-input.md"], generated_by: roster.sam.name, generated_by_email: roster.sam.email, model: "gemini-2.5-pro" },
  ].map((item) => SkillIteration.parse(item));
  skill.comments = [SkillComment.parse({ id: "c1", author_email: roster.sam.email, author_name: roster.sam.name, body: "SAM DOCUMENT TEXT is wrong", iteration_id: "sam-doc-3a", status: "open" })];
  await deps.skills.append(skill, [{ role: "user", text: "CHAT SECRET", created_at: "Today 10:00" }], { writeKind: "manual_save", createdBy: "" });
});
afterEach(() => {
  vi.restoreAllMocks();
  setDeps(undefined);
});

const sarah = () => roster.cookie(roster.sarah);
// Everything the model was sent: the system instruction (where the test writer's prompt lives) and the contents.
const sent = (index: number) => [genai.requests[index].systemInstruction ?? "", ...genai.requests[index].contents.map((part) => ("text" in part ? part.text : ""))].join("\n");

function expectBlind(text: string) {
  for (const word of CREATOR_WORDS) expect(text, `must not carry "${word}"`).not.toContain(word);
}

describe("what an SME tester is sent", () => {
  it("is the skill alone on the skill page: no creator file, document, chat or attached document, and the package sub skill's skill.md without its documents", async () => {
    const response = await readSkill(request("/api/skills/s1", "GET", sarah()), withParams({ skillId: "s1" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.files.map((file: { name: string }) => file.name)).toEqual(["sarah-input.md"]);
    expect(body.iterations).toEqual([]);
    expect(body.comments).toEqual([]);
    expect(body.messages).toEqual([]);
    expect(body.publication_document).toBe("");
    expect(body.skill_markdown).toContain("## 1. Summary");
    expect(body.sub_skill_package[0].skill_markdown).toContain("Writes the PK table.");
    expectBlind(JSON.stringify(body));
  });

  it("is the same skill in the tester's task list", async () => {
    const body = await (await testingTasks(request("/api/skills/testing-tasks", "GET", sarah()))).json();
    expect(body.map((item: { id: string }) => item.id)).toEqual(["s1"]);
    expectBlind(JSON.stringify(body));
  });

  it("names none of the creator's documents in the test panel", async () => {
    const body = await (await testRun(request("/api/skills/s1/test-run", "GET", sarah()), withParams({ skillId: "s1" }))).json();
    expect(body.sections.map((section: { id: string }) => section.id)).toEqual(["summary", "pk-table"]);
    expectBlind(JSON.stringify(body));
  });

  it("reads only the tester's own documents for the skill's questions, and answers with none of the creator's", async () => {
    genai.script(JSON.stringify({ declared: [], questions: [{ question: "Which dose?", kind: "text", options: [], suggestion: "10 mg", source: "Document 1", answered: false }] }));
    const body = await (await questions(request("/api/skills/s1/test-run/questions", "POST", sarah(), { test_inputs: "", answers: {} }), withParams({ skillId: "s1" }))).json();
    expect(body.templates).toEqual([]);
    expect(sent(0)).toContain("SARAH INPUT TEXT");
    expectBlind(sent(0));
    expectBlind(JSON.stringify(body));
  });

  it("writes the tester's test document from their own documents only, and shows them only that document", async () => {
    genai.script("# Brief\n\nSarah's document.");
    const response = await iterate(request("/api/skills/s1/iterations", "POST", sarah(), {}), withParams({ skillId: "s1" }));
    expect(response.status).toBe(200);
    const prompt = sent(0);
    expect(prompt).toContain("SARAH INPUT TEXT");
    expect(prompt).toContain("the SME tester's own test documents");
    expectBlind(prompt);
    const body = await response.json();
    expect(body.iterations).toHaveLength(1);
    expect(body.iterations[0]).toMatchObject({ generated_by: roster.sarah.name, input_files: ["sarah-input.md"] });
    expectBlind(JSON.stringify(body));
    // The record keeps every document; only the tester's view is cut down.
    expect((await deps.skills.get("s1"))!.iterations.map((item) => item.id)).toEqual(["creator-doc-9f", "sam-doc-3a", body.iterations[0].id]);
  });

  it("refuses a tester's regeneration from the creator's or another tester's document as not found, naming none of their files", async () => {
    // The creator's document read a chosen input document: its name must never come back to the tester.
    const record = (await deps.skills.get("s1"))!;
    record.iterations[0] = { ...record.iterations[0], input_selection: ["creator-uspi.pdf"] };
    await deps.skills.append(record, await deps.skills.messages("s1"), { writeKind: "manual_save", createdBy: "" });
    vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
    const agents = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", agents);
    try {
      for (const base of ["creator-doc-9f", "sam-doc-3a"]) {
        const response = await iterate(request("/api/skills/s1/iterations", "POST", sarah(), { section_ids: ["summary"], base_iteration: base }), withParams({ skillId: "s1" }));
        const body = await response.json();
        expect([base, response.status, body.error?.code]).toEqual([base, 404, "base_iteration_not_found"]);
        expectBlind(JSON.stringify(body));
      }
      expect(agents).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("refuses a tester every creator file, exactly as a file that does not exist", async () => {
    const record = (await deps.skills.get("s1"))!;
    for (const name of ["creator-uspi.pdf", "creator-template.md", "creator-example.md", "sam-input.md"]) {
      const file = record.files.find((item) => item.name === name)!;
      const response = await downloadFile(request(`/api/skills/s1/files/${file.id}`, "GET", sarah()), withParams({ skillId: "s1", fileId: file.id }));
      expect([name, response.status]).toEqual([name, 404]);
    }
    const mine = record.files.find((item) => item.name === "sarah-input.md")!;
    expect((await downloadFile(request(`/api/skills/s1/files/${mine.id}`, "GET", sarah()), withParams({ skillId: "s1", fileId: mine.id }))).status).toBe(200);
  });
});
