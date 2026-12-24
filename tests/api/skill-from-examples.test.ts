// Building a skill from the creator's examples: the input documents, the template and the finished output are read
// together in one model call, and what it learned is written into the skill's sections, rules, checks and guardrails.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { GenAIError, MemoryGenAI } from "@/server/genai/vertex";
import { LIMITS } from "@/server/agents/contract";
import { skillOutline } from "@/server/agents/request";
import { EXAMPLES_INSTRUCTION, STYLE_GUIDE_INSTRUCTION, sectionContent, skillRules, type ExamplesAnalysis, type StyleGuideRules } from "@/server/skills/fromExamples";
import { generationFiles } from "@/server/skills/generate";
import { setSkillFileKind } from "@/server/skills/service";
import { extractCachePath } from "@/server/skills/extract";
import { documentFilePath } from "@/server/skills/workspace";
import { parseSkill } from "@/lib/skill";
import { SkillRecord } from "@/shared/api/skills";
import { POST as fromExamples } from "../../src/app/api/skills/[skillId]/from-examples/route";
import { POST as sendMessage } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { attachSession } from "@/server/skill-sessions/service";
import { sessionMessages } from "@/server/skill-sessions/api";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  db = new MemoryDatabase();
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai, now: () => new Date("2026-10-10T12:00:00Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const FILES = [
  { id: "f1", name: "label.md", kind: "reference", stage: "creation", uploaded_by: "" },
  { id: "f2", name: "study-report.md", kind: "reference", stage: "creation", uploaded_by: "" },
  { id: "f3", name: "brief-template.md", kind: "template", stage: "creation", uploaded_by: "" },
  { id: "f4", name: "brief-example.md", kind: "training", stage: "training", uploaded_by: "" },
  { id: "f5", name: "held-out.md", kind: "validation", stage: "validation", uploaded_by: "" },
];

async function seed(fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({ id: "s1", name: "Untitled skill 3", owner: roster.maya.email, status: "draft", version: "0.1", model: "gemini-2.5-flash", files: FILES, ...fields });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: roster.maya.email });
  const text: Record<string, string> = {
    "label.md": "Label: dose 2 mg daily.",
    "study-report.md": "Study 101 enrolled 40 patients.",
    "brief-template.md": "# Brief\n## Summary\n## Dosing",
    "brief-example.md": "# Brief\n## Summary\nStudy 101 (n=40).\n## Dosing\n2 mg daily.",
    "held-out.md": "HELD OUT VALIDATION TEXT",
  };
  for (const [name, body] of Object.entries(text)) await deps.objects.writeBytes(documentFilePath("s1", name), Buffer.from(body), "text/markdown");
}

const ANALYSIS: ExamplesAnalysis = {
  summary: "The brief summarises the study report and copies the dose from the label.",
  name: "Dose Brief",
  document_type: "Dose brief",
  description: "Writes a one-page dose brief from the label and the study report.",
  out_of_scope: "Does not write safety narratives.",
  source_documents: [
    { name: "Prescribing Information", required: true, how_to_identify: "Titled label", what_to_extract: "Approved dose" },
    { name: "Clinical Study Report", required: false, how_to_identify: "Has a synopsis", what_to_extract: "Enrolment and design" },
  ],
  sections: [
    {
      name: "Summary",
      purpose: "States what was studied",
      draft_after: ["Dosing"],
      sources: ["Clinical Study Report"],
      must_include: ["study id", "number enrolled."],
      guidance: ["One paragraph\nno bullets"],
      pitfalls: ["**Sources:** never claim efficacy"],
      if_missing: "Write Not reported.",
    },
    { name: "Dosing", purpose: "The approved dose", draft_after: [], sources: ["Prescribing Information"], must_include: ["dose and frequency"], guidance: [], pitfalls: [], if_missing: "" },
  ],
  formatting: ["Headings in title case"],
  rules: ["Copy doses exactly as the label states them"],
  author_questions: ["Which audience is the brief for?"],
  metadata_to_confirm: [{ field: "Product name", where_found: "Label title" }],
  preflight_checks: ["The label is present"],
  order_of_work: ["Dosing", "Summary"],
  quality_checks: ["Every dose matches the label"],
  guardrails: ["Never invent a number", "Never promote off-label use"],
  gaps: ["No example of a missing study report"],
};

const post = (cookie: string, body: unknown = {}) => fromExamples(request("/api/skills/s1/from-examples", "POST", cookie, body), withParams({ skillId: "s1" }));
const sentText = () => genai.requests.at(-1)!.contents.map((part) => ("text" in part ? part.text : "")).join("\n");

describe("build from examples, asked for in the Skill Studio chat", () => {
  const chat = (sessionId: string, body: Record<string, unknown>) =>
    sendMessage(request(`/api/skill-sessions/${sessionId}/messages`, "POST", roster.cookie(roster.maya), { model: "gemini-2.5-flash", ...body }), withParams({ sessionId }));
  const buildCalls = () => genai.requests.filter((item) => item.systemInstruction === EXAMPLES_INSTRUCTION).length;
  const lastSuggestions = async () => (await deps.skills.messages("s1")).at(-1)?.suggestions ?? [];

  async function proposed(text = "build the skill from the files") {
    await seed();
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    genai.script(JSON.stringify(ANALYSIS));
    const response = await chat(session.id, { text });
    return { session, response, body: await response.json() };
  }

  it("reads the files' roles from the message and proposes the build, writing nothing until the colleague says yes", async () => {
    const asUploaded = [
      { id: "g1", name: "SRD_2_Long term use (UC).md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      { id: "g2", name: "USPI.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      { id: "g3", name: "Publication_01.md", kind: "training", stage: "training", uploaded_by: roster.maya.email },
    ];
    await seed({ files: asUploaded });
    for (const file of asUploaded) await deps.objects.writeBytes(documentFilePath("s1", file.name), Buffer.from(`text of ${file.name}`), "text/markdown");
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    const text = "the srd_2_long term use is the outputfile and all other are input file, now write a skill that writes the same type and format of output doc when similar docs are given";
    // The chat model reads the roles and the request; then the build reads the files, once.
    genai.script(JSON.stringify({
      assistant_message: "Marked the SRD as the output and the rest as inputs.",
      file_roles: [{ file: "SRD_2_Long term use (UC).md", role: "output" }, { file: "USPI.md", role: "input" }, { file: "Publication_01.md", role: "input" }],
      build_from_examples: true,
    }));
    genai.script(JSON.stringify(ANALYSIS));
    const response = await chat(session.id, { text });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skill.files.map((file: { name: string; kind: string }) => [file.name, file.kind])).toEqual([
      ["SRD_2_Long term use (UC).md", "training"],
      ["USPI.md", "reference"],
      ["Publication_01.md", "reference"],
    ]);
    expect(genai.requests[1].systemInstruction).toBe(EXAMPLES_INSTRUCTION);
    // Nothing is written: the skill keeps its name and has no sections.
    expect(body.skill.sections).toEqual([]);
    expect(body.name).toBe("Untitled skill 3");
    expect(body.assistant_message).toContain("Nothing in the skill changes until you say yes.");
    expect(body.assistant_message).toContain("Shall I build the skill from the examples: an outline of 2 sections (Summary, Dosing)");
    const [suggestion] = body.messages.at(-1).suggestions;
    expect(suggestion).toMatchObject({ action: "build_from_examples", status: "open", requires_confirmation: true, outline: ["Summary", "Dosing"] });
    // The build's summary is the suggestion's text, not the reply.
    expect(suggestion.reason).toContain("Worked out from the examples: output SRD_2_Long term use (UC).md");
    expect(body.assistant_message).not.toContain("Worked out from the examples");
    // The browser gets the build's summary, never the build: not in the reply, the transcript or the skill detail. The
    // record keeps the build for the acceptance.
    expect(suggestion).not.toHaveProperty("build");
    expect(suggestion.build_summary).toEqual({
      sections: 2,
      headings: ["Summary", "Dosing"],
      rules: expect.any(Number),
      guardrails: 2,
      author_questions: 1,
      model: "gemini-2.5-flash",
      prompt_version: expect.stringMatching(/^builder\/\d+\+gov\/\d+$/),
    });
    const transcript = await sessionMessages(deps, roster.maya, session.id);
    for (const payload of [body, transcript, body.skill]) expect(JSON.stringify(payload)).not.toMatch(/"build":/);
    expect((await deps.skills.messages("s1")).at(-1)?.suggestions?.[0].build?.sections).toHaveLength(2);
    expect(body.messages.filter((item: { text: string }) => item.text === text)).toHaveLength(1);

    // A yes applies the build that was worked out, with no second analysis.
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "yes" })).json();
    expect(buildCalls()).toBe(1);
    expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(accepted.name).toBe("Dose Brief");
    expect(accepted.skill.guardrails).toContain("- Never invent a number\n- Never promote off-label use");
    expect(accepted.skill.structuring_questions).toEqual(["Which audience is the brief for?"]);
    expect(accepted.messages.at(-3).suggestions[0].status).toBe("accepted");
    expect((db.rows.get("skill_versions") ?? []).some((row) => (row as { write_kind?: string }).write_kind === "build_from_examples")).toBe(true);
  });

  it("merges the build's guardrails, adds its questions once, and holds a document type the skill already has", async () => {
    await seed({ guardrails: "- Keep the brief to one page", structuring_questions: ["Which audience is the brief for?"], document_type: "Field brief" });
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    genai.script(JSON.stringify(ANALYSIS));
    await chat(session.id, { text: "build the skill from the files" });
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "yes" })).json();
    expect(accepted.skill.guardrails).toContain("Keep the brief to one page");
    expect(accepted.skill.guardrails).toContain("Never invent a number");
    expect(accepted.skill.structuring_questions).toEqual(["Which audience is the brief for?"]);
    expect(accepted.skill.document_type).toBe("Field brief");
    expect(accepted.messages.at(-1).pending_confirmations).toEqual([expect.objectContaining({ field: "document_type", from: "Field brief", to: "Dose brief" })]);
  });

  it("applies the build when its card is accepted by id", async () => {
    const { session } = await proposed();
    const [suggestion] = await lastSuggestions();
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "", accept: [suggestion.id] })).json();
    expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(buildCalls()).toBe(1);
  });

  it("does not apply a build whose files changed since it was worked out", async () => {
    const { session } = await proposed();
    const record = (await deps.skills.get("s1"))!;
    await deps.skills.append({ ...record, files: record.files.filter((file) => file.name !== "study-report.md") }, await deps.skills.messages("s1"), { writeKind: "manual_save", createdBy: roster.maya.email });
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const accepted = await (await chat(session.id, { text: "yes" })).json();
    expect(accepted.skill.sections).toEqual([]);
    expect(accepted.assistant_message).toContain("The files changed since I worked out the build");
  });

  it("does not work out again a build the colleague declined for the same files", async () => {
    const { session } = await proposed();
    genai.script(JSON.stringify({ assistant_message: "Left as it is." }));
    await chat(session.id, { text: "no" });
    expect((await deps.skills.messages("s1")).at(-3)?.suggestions?.[0].status).toBe("declined");
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    const again = await (await chat(session.id, { text: "build the skill from the files" })).json();
    expect(buildCalls()).toBe(1);
    expect(again.assistant_message).toContain("I offered a build from these files before and it was not taken");
    expect(again.skill.sections).toEqual([]);
  });

  it("leaves out of an accepted build what names a value no message or file contains (rule R7)", async () => {
    await seed();
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    const invented = { ...ANALYSIS, sections: [...ANALYSIS.sections, { ...ANALYSIS.sections[1], name: "Titration", purpose: "Start at 75 mg for study ZZ-9999" }] };
    genai.script(JSON.stringify(invented));
    await chat(session.id, { text: "build the skill from the files" });
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "yes" })).json();
    expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(JSON.stringify(accepted.skill.sections)).not.toMatch(/75 mg|ZZ-9999/);
    expect(accepted.assistant_message).toContain('I left these out of the build, because each names a value that no message of yours and no example file contains: the section "Titration".');
  });

  it("says the build could not run, with its reason code, then asks the planned question; the skill is left as it was", async () => {
    await seed({ instructions: "Use only the label.", sections: [{ name: "Summary", content: "**Expectation:** The summary." }] });
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(
      JSON.stringify({
        assistant_message: "Building it. I set the dose to 75 mg for ZZ-1234.",
        instructions: "Always cite study ZZ-1234 at 75 mg.",
        description: "Writes the ZZ-1234 dose brief.",
        sections: [{ name: "Dosing", content: "Always cite study ZZ-1234 at 75 mg." }],
        build_from_examples: true,
      }),
    );
    genai.script(new GenAIError(502, "unavailable"));
    const response = await chat(session.id, { text: "build the skill from the files" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.assistant_message).toMatch(/^I could not build the skill from the examples \(model_error\)\.\n\n\S/);
    expect(body.assistant_message).not.toMatch(/I will build|worked out a skill/);
    const saved = (await deps.skills.get("s1"))!;
    expect(saved.instructions).toBe("Use only the label.");
    expect(saved.sections.map((item) => item.name)).toEqual(["Summary"]);
    expect(JSON.stringify(saved)).not.toMatch(/75 mg|ZZ-1234/);
    expect(JSON.stringify(await deps.skills.messages("s1"))).not.toMatch(/75 mg|ZZ-1234/);
  });

  it("refuses a build on a published skill", async () => {
    await seed({ status: "published" });
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    const response = await chat(session.id, { text: "build the skill from the files" });
    expect(response.status).toBe(409);
    expect(genai.requests).toHaveLength(0);
  });

  // The output example uploaded as an input: the build depends on the role the chat model reads for it.
  async function proposedOnInferredRole() {
    // A name the file-name guess does not read as an output.
    await seed({ files: FILES.map((file) => (file.id === "f4" ? { ...file, name: "brief-final.md", kind: "reference", stage: "creation" } : file)) });
    await deps.objects.writeBytes(documentFilePath("s1", "brief-final.md"), Buffer.from("# Brief\n## Summary\nStudy 101 (n=40)."), "text/markdown");
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", file_roles: [{ file: "brief-final.md", role: "output" }], build_from_examples: true }));
    genai.script(JSON.stringify(ANALYSIS));
    const body = await (await chat(session.id, { text: "build the skill from the files" })).json();
    return { session, body };
  }

  it("accepting the build card alone also sets the file role the build was worked out on, in the same write", async () => {
    const { session, body } = await proposedOnInferredRole();
    const reply = body.messages.at(-1);
    expect(reply.pending_confirmations).toEqual([expect.objectContaining({ field: "file_role", section: "brief-final.md", from: "input", to: "output" })]);
    const card = reply.suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    expect(card.proposal).toContain("This also marks brief-final.md as the output file.");
    expect(body.skill.files.find((file: { name: string }) => file.name === "brief-final.md").kind).toBe("reference");
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "", accept: [card.id] })).json();
    expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(accepted.skill.files.find((file: { name: string }) => file.name === "brief-final.md")).toMatchObject({ kind: "training", kind_chosen: true });
    expect(accepted.messages.at(-3).suggestions[0].status).toBe("accepted");
    // The role's own hold was applied with the build: accepted, no longer an open card.
    expect(accepted.messages.at(-3).pending_confirmations[0].status).toBe("accepted");
  });

  it.each([
    ["in the same request", true],
    ["by an earlier card", false],
  ])("withdraws the build when the colleague declines the role it depends on %s", async (_label, together) => {
    const { session, body } = await proposedOnInferredRole();
    const reply = body.messages.at(-1);
    const card = reply.suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    const hold = reply.pending_confirmations[0];
    if (!together) {
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      await chat(session.id, { text: "", decline: [hold.id] });
    }
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const answered = await (await chat(session.id, { text: "", accept: [card.id], ...(together ? { decline: [hold.id] } : {}) })).json();
    expect(answered.assistant_message).toContain(
      "You declined marking brief-final.md as the output file, so I did not apply the build, which depends on it. Ask for the build again once the roles are settled.",
    );
    expect(answered.skill.sections).toEqual([]);
    expect(answered.skill.files.find((file: { name: string }) => file.name === "brief-final.md").kind).toBe("reference");
    const stored = await deps.skills.messages("s1");
    const offered = stored.find((message) => message.suggestions?.some((item) => item.action === "build_from_examples"));
    expect(offered?.suggestions?.find((item) => item.action === "build_from_examples")?.status).toBe("withdrawn");
  });

  it("refuses a build whose file role the colleague changed since, offers it again, and applies it once the role is back", async () => {
    const { session, body } = await proposedOnInferredRole();
    const card = body.messages.at(-1).suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    await setSkillFileKind(deps, roster.maya, "s1", "f4", { kind: "template" });
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const accepted = await (await chat(session.id, { text: "", accept: [card.id] })).json();
    expect(accepted.skill.sections).toEqual([]);
    expect(accepted.assistant_message).toContain("You changed what brief-final.md is since I worked out the build, so I did not apply it.");
    expect(accepted.skill.files.find((file: { name: string }) => file.name === "brief-final.md").kind).toBe("template");
    // The old card is carried to this reply, which offers the same build again.
    expect(accepted.messages.at(-3).suggestions[0].status).toBe("carried");
    const again = accepted.messages.at(-1).suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    expect(again).toMatchObject({ status: "open", from_ids: [card.id] });
    // The role back as it was: the build applies, accepted by the card's first id, with no new analysis.
    await setSkillFileKind(deps, roster.maya, "s1", "f4", { kind: "reference" });
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const applied = await (await chat(session.id, { text: "", accept: [card.id] })).json();
    expect(applied.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(buildCalls()).toBe(1);
  });

  it("withdraws a build offered again when its role is still changed at the second accept", async () => {
    const { session, body } = await proposedOnInferredRole();
    const card = body.messages.at(-1).suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    await setSkillFileKind(deps, roster.maya, "s1", "f4", { kind: "template" });
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await (await chat(session.id, { text: "", accept: [card.id] })).json();
    const again = first.messages.at(-1).suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const still = await chat(session.id, { text: "", accept: [again.id] });
    expect(still.status).toBe(200);
    const stillBody = await still.json();
    expect(stillBody.assistant_message).toContain("so I did not apply it. Ask for the build again once the roles are settled.");
    expect(stillBody.messages.at(-3).suggestions.find((item: { action: string }) => item.action === "build_from_examples").status).toBe("withdrawn");
    expect((stillBody.messages.at(-1).suggestions ?? []).filter((item: { action: string }) => item.action === "build_from_examples")).toEqual([]);
    expect(stillBody.skill.sections).toEqual([]);
  });

  it("does not work out again a build that lapsed for the same files, when a later message asks for it", async () => {
    const { session } = await proposed();
    genai.script(JSON.stringify({ assistant_message: "Field medical, noted." }));
    await chat(session.id, { text: "Who reads these briefs? Field medical." });
    expect((await deps.skills.messages("s1")).at(-3)?.suggestions?.[0].status).toBe("lapsed");
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    const again = await (await chat(session.id, { text: "build the skill from the files" })).json();
    expect(buildCalls()).toBe(1);
    expect(again.assistant_message).toContain("I offered a build from these files before and it was not taken");
  });

  // The build's clock starts with the chat turn: the time spent reading the files is counted against it.
  describe("with slow file reads", () => {
    let offset = 0;
    beforeEach(() => {
      offset = 0;
      const now = Date.now.bind(Date);
      vi.spyOn(Date, "now").mockImplementation(() => now() + offset);
    });
    afterEach(() => vi.restoreAllMocks());
    // Once the chat call is made, each file read takes `stall` ms of the turn's clock.
    const stallReads = (stall: number) => {
      const read = deps.objects.readBytes.bind(deps.objects);
      vi.spyOn(deps.objects, "readBytes").mockImplementation(async (key: string) => {
        if (genai.requests.length) offset += stall;
        return read(key);
      });
    };

    it("gives the analysis only what the turn has left after the reads", async () => {
      await seed();
      const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
      stallReads(25_000);
      genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
      genai.script(JSON.stringify(ANALYSIS));
      await chat(session.id, { text: "build the skill from the files" });
      const analysis = genai.requests.find((item) => item.systemInstruction === EXAMPLES_INSTRUCTION)!;
      // Four example files read at 25 s each: at most 275 - 100 s left.
      expect(analysis.timeoutMs).toBeLessThanOrEqual(175_000);
    });

    it("says no_time_left and makes no analysis call when the reads use up the turn", async () => {
      await seed();
      const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
      stallReads(70_000);
      genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
      const body = await (await chat(session.id, { text: "build the skill from the files" })).json();
      expect(buildCalls()).toBe(0);
      expect(body.assistant_message).toContain("I could not build the skill from the examples (no_time_left).");
    });
  });

  it("accepting the build card by id applies the role it was worked out on: both files inputs, the report proposed as the output", async () => {
    const files = [
      { id: "n1", name: "notes.md", kind: "reference", stage: "creation", uploaded_by: "" },
      { id: "r1", name: "report.md", kind: "reference", stage: "creation", uploaded_by: "" },
    ];
    await seed({ files });
    await deps.objects.writeBytes(documentFilePath("s1", "notes.md"), Buffer.from("Visit notes for site 12."), "text/markdown");
    await deps.objects.writeBytes(documentFilePath("s1", "report.md"), Buffer.from("# Report\n## Summary\nSite 12 was visited."), "text/markdown");
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Building.", file_roles: [{ file: "report.md", role: "output" }], build_from_examples: true }));
    genai.script(JSON.stringify(ANALYSIS));
    const proposedBody = await (await chat(session.id, { text: "build the skill from the files" })).json();
    const card = proposedBody.messages.at(-1).suggestions.find((item: { action: string }) => item.action === "build_from_examples");
    expect(card.proposal).toContain("This also marks report.md as the output file.");
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = await (await chat(session.id, { text: "", accept: [card.id] })).json();
    expect(accepted.assistant_message).not.toContain("The files changed");
    expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(accepted.skill.files.map((file: { name: string; kind: string }) => [file.name, file.kind])).toEqual([["notes.md", "reference"], ["report.md", "training"]]);
  });

  describe("an accepted build's values checked against a PDF example (rule R7)", () => {
    const PDF = { id: "p1", name: "Label.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 18, uploaded_by: "" };
    const BYTES = Buffer.from("%PDF-1.7 synthetic");
    const titration = { ...ANALYSIS, sections: [...ANALYSIS.sections, { ...ANALYSIS.sections[1], name: "Titration", purpose: "Start at 7 mg daily" }] };
    async function acceptedWithPdf(cached: boolean) {
      await seed({ files: [...FILES, PDF] });
      await deps.objects.writeBytes(documentFilePath("s1", PDF.name), BYTES, "application/pdf");
      if (cached) {
        const result = { contract: "docgen-extract", version: "1", fileName: PDF.name, mediaType: "application/pdf", pages: 1, text: "[[page 1]]\nThe dose is 7 mg daily.", truncated: false, images: [], charts: [], warnings: [] };
        const sha256 = createHash("sha256").update(BYTES).digest("hex");
        await deps.objects.writeText(extractCachePath("s1", PDF), JSON.stringify({ sha256, result }), "application/json");
      }
      const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
      genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
      genai.script(JSON.stringify(titration));
      await chat(session.id, { text: "build the skill from the files" });
      genai.script(JSON.stringify({ assistant_message: "Applied." }));
      return (await chat(session.id, { text: "yes" })).json();
    }

    it("keeps a value the PDF's extracted text contains", async () => {
      const accepted = await acceptedWithPdf(true);
      expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing", "Titration"]);
    });

    it("leaves out a value it could not check against a PDF with no extracted text, and says so, without claiming no file contains it", async () => {
      const accepted = await acceptedWithPdf(false);
      expect(accepted.skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
      expect(accepted.assistant_message).toContain("I could not check against the example files (I could not read the text of Label.pdf)");
      expect(accepted.assistant_message).toContain("If a value is right, tell me the value and I will add it.");
      expect(accepted.assistant_message).not.toContain("no example file contains");
    });
  });

  it("returns the build card to open and says only that it was not applied, when the files cannot be read again and the chat model is down", async () => {
    const { session } = await proposed();
    const [card] = await lastSuggestions();
    const prefix = documentFilePath("s1", "label.md").replace(/label\.md$/, "");
    const read = deps.objects.readBytes.bind(deps.objects);
    let failed = false;
    const spy = vi.spyOn(deps.objects, "readBytes").mockImplementation(async (key: string) => {
      // The first read after the accept is the build's check of the example files; the rest of the turn reads as usual.
      if (key.startsWith(prefix) && !failed) {
        failed = true;
        throw new Error("storage down");
      }
      return read(key);
    });
    genai.script(new GenAIError(502, "unavailable"));
    try {
      const response = await chat(session.id, { text: "", accept: [card.id] });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.assistant_message).not.toContain("I applied");
      expect(body.assistant_message).toContain("so I did not apply it (storage_read)");
      // The offline draft may answer the turn; the build itself was not applied.
      expect(JSON.stringify((await deps.skills.get("s1"))!.audit_trail)).not.toContain("Built the skill from examples");
      const messages = await deps.skills.messages("s1");
      expect(messages.at(-3)?.suggestions?.[0].status).toBe("carried");
      const again = messages.at(-1)?.suggestions?.find((item) => item.action === "build_from_examples");
      expect(again?.status).toBe("open");
      // Storage back and the chat model answering: the build offered again is accepted by its new id, with no new analysis.
      spy.mockRestore();
      genai.script(JSON.stringify({ assistant_message: "Applied." }));
      const retried = await chat(session.id, { text: "", accept: [again!.id] });
      expect(retried.status).toBe(200);
      expect((await retried.json()).skill.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
      expect(buildCalls()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("answers an ordinary message with the chat turn alone", async () => {
    await seed();
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    genai.script(JSON.stringify({ assistant_message: "Field medical, noted." }));
    const chatted = await chat(session.id, { text: "Who reads these briefs? Field medical." });
    expect(chatted.status).toBe(200);
    expect(genai.requests).toHaveLength(1);
    expect(genai.requests[0].systemInstruction).not.toBe(EXAMPLES_INSTRUCTION);
  });
});

describe("POST /api/skills/{skillId}/from-examples", () => {
  it("merges guardrails and adds each question for the author once, exactly as an accepted build in the chat does", async () => {
    const saved = { guardrails: "- Keep the brief to one page", structuring_questions: ["Which audience is the brief for?", "Is this an update?"] };
    // The route.
    await seed(saved);
    genai.script(JSON.stringify(ANALYSIS));
    const routed = await (await post(roster.cookie(roster.maya))).json();
    // The chat, accepted with a yes.
    await seed(saved);
    const session = await attachSession(deps, roster.maya, (await deps.skills.get("s1"))!);
    const chat = (text: string) => sendMessage(request(`/api/skill-sessions/${session.id}/messages`, "POST", roster.cookie(roster.maya), { text, model: "gemini-2.5-flash" }), withParams({ sessionId: session.id }));
    genai.script(JSON.stringify({ assistant_message: "Building.", build_from_examples: true }));
    genai.script(JSON.stringify(ANALYSIS));
    await chat("build the skill from the files");
    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const accepted = (await (await chat("yes")).json()).skill;
    for (const skill of [routed, accepted]) {
      expect(skill.guardrails).toContain("Keep the brief to one page");
      expect(skill.guardrails).toContain("Never invent a number");
      expect(skill.structuring_questions).toEqual(["Which audience is the brief for?", "Is this an update?"]);
    }
    expect(routed.guardrails).toBe(accepted.guardrails);
    expect(routed.sections.map((item: { name: string }) => item.name)).toEqual(accepted.sections.map((item: { name: string }) => item.name));
  });

  it("reads the inputs, template and output in full, and writes what it learned into the skill", async () => {
    await seed({ guardrails: "Old guardrail." });
    genai.script(JSON.stringify(ANALYSIS));

    const response = await post(roster.cookie(roster.maya), { direction: "The audience is field medical." });
    expect(response.status).toBe(200);

    const sent = genai.requests.at(-1)!;
    expect(sent.systemInstruction).toBe(EXAMPLES_INSTRUCTION);
    expect(sent.model).toBe("gemini-2.5-flash");
    const prompt = sentText();
    expect(prompt).toContain("=== TEMPLATE: brief-template.md ===");
    expect(prompt).toContain("=== OUTPUT EXAMPLE: brief-example.md ===\n# Brief\n## Summary\nStudy 101 (n=40).");
    expect(prompt).toContain("=== INPUT: label.md ===\nLabel: dose 2 mg daily.");
    expect(prompt).toContain('Direction from the skill creator: "The audience is field medical."');
    expect(prompt).not.toContain("HELD OUT VALIDATION TEXT");

    const body = await response.json();
    expect(body.name).toBe("Dose Brief");
    expect(body.document_type).toBe("Dose brief");
    expect(body.description).toBe(ANALYSIS.description);
    expect(body.do_not_use).toBe("Does not write safety narratives.");
    expect(body.criteria).toBe("- Every dose matches the label");
    // Merged into the skill's own guardrails, as an accepted build in the chat is, in the saved text's form (prose).
    expect(body.guardrails).toBe("Old guardrail. Never invent a number. Never promote off-label use.");
    expect(body.structuring_questions).toEqual(["Which audience is the brief for?"]);
    expect(body.instructions).toContain("- Copy doses exactly as the label states them");
    expect(body.instructions).toContain("### Source documents\n- Prescribing Information (required). Identify it by: Titled label Extract: Approved dose");
    expect(body.instructions).toContain("### Confirm with the author\n- Product name (found in: Label title)");
    expect(body.instructions).toContain("### Order of work\n1. Dosing\n2. Summary");
    expect(body.sections.map((item: { name: string }) => item.name)).toEqual(["Summary", "Dosing"]);
    expect(body.version).not.toBe("0.1");

    const messages = body.messages ?? [];
    // The thread shows the creator's own words, never the request sent to the model.
    expect(messages.at(-2)).toMatchObject({ role: "user", text: "The audience is field medical." });
    expect(messages.at(-1)).toMatchObject({ role: "assistant" });
    expect(messages.at(-1).text).toContain("Built from the examples: output brief-example.md; template brief-template.md; inputs label.md, study-report.md.");
    expect(messages.at(-1).text).toContain("- No example of a missing study report");
    expect((db.rows.get("skill_versions") ?? []).at(-1)).toMatchObject({ write_kind: "build_from_examples" });
  });

  it("writes skill.md so the document agents see only the output sections, each with its expectation, sources and fallback", async () => {
    await seed();
    genai.script(JSON.stringify(ANALYSIS));
    await post(roster.cookie(roster.maya));
    const skill = (await deps.skills.getCurrent("s1"))!.record;

    const outline = skillOutline(skill);
    expect(outline.map((section) => [section.id, section.parsed.heading])).toEqual([
      ["summary", "1. Summary"],
      ["dosing", "2. Dosing"],
    ]);
    const summary = parseSkill(skill.skill_markdown).sections[0];
    expect(summary.expectation).toContain("Purpose: States what was studied. Must include: study id; number enrolled. Guidance: One paragraph no bullets.");
    expect(summary.expectation).toContain("Do not: Sources: never claim efficacy.");
    expect(summary.sources).toEqual(["Clinical Study Report"]);
    expect(skill.skill_markdown).toContain("**If missing:** Write Not reported.");
    expect(skill.skill_markdown).toContain("## Rules\n\n- Copy doses exactly");
  });

  it("asks for an output file and inputs before calling the model", async () => {
    await seed({ files: FILES.filter((item) => item.kind !== "training") });
    const noOutput = await post(roster.cookie(roster.maya));
    expect(noOutput.status).toBe(422);
    expect((await noOutput.json()).error.code).toBe("no_output_example");

    await seed({ files: FILES.filter((item) => item.kind !== "reference") });
    const noInputs = await post(roster.cookie(roster.maya));
    expect(noInputs.status).toBe(422);
    expect((await noInputs.json()).error.code).toBe("no_input_documents");
    expect(genai.requests).toHaveLength(0);
  });

  it("is the owner's alone, and not on a published skill", async () => {
    await seed();
    expect((await post(roster.cookie(roster.jordan))).status).toBe(403);
    expect((await post(roster.cookie(roster.sarah))).status).toBe(403);

    await seed({ status: "published" });
    const published = await post(roster.cookie(roster.maya));
    expect(published.status).toBe(409);
    expect(genai.requests).toHaveLength(0);
  });

  it("leaves the skill unchanged when the model fails or replies off-schema", async () => {
    await seed({ description: "Before." });
    genai.script(new GenAIError(504, "deadline"));
    const slow = await post(roster.cookie(roster.maya));
    expect(slow.status).toBe(504);

    genai.script(JSON.stringify({ summary: "no sections" }));
    const off = await post(roster.cookie(roster.maya));
    expect(off.status).toBe(502);
    expect((await off.json()).error.message).toBe("The assistant is unavailable right now.");
    expect((await deps.skills.getCurrent("s1"))!.record.description).toBe("Before.");
  });

  it("uses the model the creator chose, and refuses one the project can't call", async () => {
    await seed();
    genai.script(JSON.stringify(ANALYSIS));
    expect((await post(roster.cookie(roster.maya), { model: "gemini-3.8-flash" })).status).toBe(200);
    expect(genai.requests.at(-1)!.model).toBe("gemini-3.8-flash");

    const refused = await post(roster.cookie(roster.maya), { model: "not-a-model" });
    expect(refused.status).toBe(400);
    expect(genai.requests).toHaveLength(1);
  });

  it("turns a style guide into rules in its own call, merges them in, and never hands it to document generation", async () => {
    await seed({ files: [...FILES, { id: "f6", name: "style-guide.md", kind: "style-guide", stage: "creation", uploaded_by: "" }] });
    await deps.objects.writeBytes(documentFilePath("s1", "style-guide.md"), Buffer.from("p values are lowercase: p<0.01."), "text/markdown");
    const guide: StyleGuideRules = {
      formatting: ["Tables use the Word Table function"],
      writing: ["Write p values as p<0.01"],
      sections: [{ name: "SUMMARY", rules: ["Summary tables are not numbered"] }, { name: "References", rules: ["References in NLM style"] }],
      quality_checks: ["Every p value is lowercase"],
      conflicts: ["The example numbers its headings"],
    };
    genai.script(JSON.stringify(ANALYSIS));
    genai.script(JSON.stringify(guide));

    const response = await post(roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    const [examples, styleGuide] = genai.requests.map((item) => ({ system: item.systemInstruction, text: item.contents.map((part) => ("text" in part ? part.text : "")).join("\n") }));
    expect(examples.system).toBe(EXAMPLES_INSTRUCTION);
    expect(examples.text).not.toContain("p values are lowercase");
    expect(examples.text).toContain("Room for rules: 4000 characters.");
    expect(styleGuide.system).toBe(STYLE_GUIDE_INSTRUCTION);
    expect(styleGuide.text).toContain("=== STYLE GUIDE: style-guide.md ===\np values are lowercase: p<0.01.");
    expect(styleGuide.text).toContain("=== OUTPUT EXAMPLE: brief-example.md ===");
    expect(styleGuide.text).not.toContain("=== INPUT:");
    expect(styleGuide.text).toContain('The skill\'s sections: "Summary", "Dosing"');

    const body = await response.json();
    expect(body.instructions).toContain("- Copy doses exactly as the label states them\n- Write p values as p<0.01\n- In References: References in NLM style");
    expect(body.instructions).toContain("### Formatting\n- Tables use the Word Table function\n- Headings in title case");
    expect(body.criteria).toBe("- Every dose matches the label\n- Every p value is lowercase");
    expect(parseSkill(body.skill_markdown).sections[0].expectation).toContain("Guidance: One paragraph no bullets; Summary tables are not numbered.");
    const summary = body.messages.at(-1).text;
    expect(summary).toContain("inputs label.md, study-report.md; style guide style-guide.md.");
    expect(summary).toContain("- Style guide and example differ: The example numbers its headings");

    const skill = (await deps.skills.getCurrent("s1"))!.record;
    expect(generationFiles(skill).map((item) => item.name)).not.toContain("style-guide.md");
  });

  it("still builds from the examples when the style guide call fails, and says the guide was not used", async () => {
    await seed({ files: [...FILES, { id: "f6", name: "style-guide.md", kind: "style-guide", stage: "creation", uploaded_by: "" }] });
    await deps.objects.writeBytes(documentFilePath("s1", "style-guide.md"), Buffer.from("Style rules."), "text/markdown");
    genai.script(JSON.stringify(ANALYSIS));
    genai.script(new GenAIError(504, "deadline"));

    const response = await post(roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.name).toBe("Dose Brief");
    expect(body.messages.at(-1).text).toContain("The style guide's rules were not added this time");
  });

  it("says so in the summary when the rules were too long and some were cut", async () => {
    await seed();
    genai.script(JSON.stringify({ ...ANALYSIS, formatting: Array.from({ length: 40 }, (_, index) => `${index}`.padEnd(400, "f")) }));
    const body = await (await post(roster.cookie(roster.maya))).json();
    expect(body.messages.at(-1).text).toContain("The rules were longer than a skill can hold");

    genai.script(JSON.stringify(ANALYSIS));
    const short = await (await post(roster.cookie(roster.maya))).json();
    expect(short.messages.at(-1).text).not.toContain("The rules were longer than a skill can hold");
  });

  it("refuses a direction longer than the bound", async () => {
    await seed();
    const response = await post(roster.cookie(roster.maya), { direction: "x".repeat(2001) });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("direction_too_long");
  });
});

describe("the written skill stays inside the generation contract", () => {
  it("keeps a section's expectation on one line and under the contract's bound", () => {
    const content = sectionContent({ ...ANALYSIS.sections[0], guidance: Array.from({ length: 40 }, () => "g".repeat(400)) });
    const expectation = content.split("\n")[0];
    expect(expectation.startsWith("**Expectation:** ")).toBe(true);
    expect(expectation.length).toBeLessThan(LIMITS.expectation);
    expect(content.split("\n").filter((line) => line.startsWith("**"))).toHaveLength(3);
  });

  it("keeps the rules under the contract's bound, keeping whole lines of the block that does not fit", () => {
    const rules = skillRules({ ...ANALYSIS, order_of_work: Array.from({ length: 40 }, (_, index) => `${index}`.padEnd(400, "o")) });
    expect(rules.length).toBeLessThanOrEqual(LIMITS.skillInstructions);
    expect(rules).toContain("### Formatting\n- Headings in title case");
    expect(rules).toContain("### Order of work\n1. 0ooo");
    expect(rules).not.toContain("39ooo");
    expect(rules).not.toContain("### Confirm with the author");
    expect(rules.split("\n").every((line) => !/^\d+\. \d/.test(line) || line.length >= 403)).toBe(true);
  });
});
