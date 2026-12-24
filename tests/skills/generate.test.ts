// Test-document generation: every prompt string and page-fitting rule,
// plus SME tester inputs.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps } from "@/server/deps";
import { CONDUCT_LAYERS } from "@/server/conduct/layers.generated";
import { composePrompt, promptVersionFor } from "@/server/conduct/compose";
import { DEFAULT_DOCUMENT_MODEL } from "@/server/genai/models";
import { GenAIError, MemoryGenAI, type GenerateRequest, type Part } from "@/server/genai/vertex";
import {
  FORMAT_INSTRUCTIONS,
  PAGE_BREAK,
  REQUEST_TEXT,
  addIteration,
  buildRequestParts,
  buildSkillRules,
  buildSystemPrompt,
  buildTurn,
  fitPages,
  generateDocument,
  requestFiles,
  stripFence,
  testerInputs,
  writeExample,
} from "@/server/skills/generate";
import { artifactName, documentFilePath, exampleFolder, examplePath } from "@/server/skills/workspace";
import { SkillFile, SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";

const CLOCK = new Date("2026-10-01T12:00:00Z");
const MAYA = "maya.patel@example.com";
const SARAH = "sarah.chen@example.com";
const JORDAN = "jordan.lee@example.com";

function file(overrides: Partial<SkillFile> & { id: string; name: string }): SkillFile {
  return SkillFile.parse({ kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "", ...overrides });
}

function skill(overrides: Record<string, unknown> = {}, files: SkillFile[] = []) {
  return SkillRecord.parse({
    id: "dose-brief",
    name: "Dose Brief",
    description: "Writes a one-page dose brief.",
    instructions: "Keep a dose table.",
    owner: MAYA,
    files,
    ...overrides,
  });
}

function textOf(parts: Part[]): string {
  return parts
    .filter((part): part is { text: string } => "text" in part)
    .map((part) => part.text)
    .join("\n");
}

function inlineOf(parts: Part[]): Array<{ mimeType: string; data: string }> {
  return parts.filter((part): part is { inlineData: { mimeType: string; data: string } } => "inlineData" in part).map((part) => part.inlineData);
}

// The system prompt and the user content together: where the composed prompt and the documents are.
function promptText(request: GenerateRequest): string {
  return `${request.systemInstruction}\n${textOf(request.contents)}`;
}

const NO_OPTIONS = { rules: "", guardrails: "", criteria: "" };

// The skill's rules (layer 2) and the turn (layer 3) as the model sees them, for checks on their wording.
function promptParts(record: SkillRecord, options: Parameters<typeof buildSkillRules>[1]): string {
  return `${buildSkillRules(record, options)}\n\n${buildTurn(record, options)}`;
}

function docxBytes(text: string): Buffer {
  const xml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
  return Buffer.from(zipSync({ "word/document.xml": strToU8(xml) }));
}

function pptxBytes(text: string): Buffer {
  const xml =
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    `<a:t>${text}</a:t></p:sld>`;
  return Buffer.from(zipSync({ "ppt/slides/slide1.xml": strToU8(xml) }));
}

function pageCount(text: string): number {
  return text.split(PAGE_BREAK).filter((page) => page.trim()).length;
}

const NO_OPTIONS_WITH_MODEL = { ...{ rules: "", guardrails: "", criteria: "" }, model: DEFAULT_DOCUMENT_MODEL };

describe("the composed test-writer prompt", () => {
  it("uses the skill markdown and author rules, in the skill's rules layer", () => {
    const record = skill({ skill_markdown: "---\ntitle: Dose Brief\n---\n## 1. Dose table\n**Expectation:** List every dose." });
    const rules = buildSkillRules(record, { rules: "Keep it formal.", guardrails: "", criteria: "Dose is present." });
    expect(rules).toContain("## 1. Dose table");
    expect(rules).toContain("Business rules: Keep it formal.");
    expect(rules).toContain("Evaluation criteria: Dose is present.");
    expect(rules).not.toContain("Guardrails:");
    expect(buildTurn(record, NO_OPTIONS)).not.toContain("Business rules");
  });

  // Follows the pattern of tests/conduct/compose.test.ts: L0, L1 (test-writer), L2, L3, in that order.
  it("equals governance, the test writer's conduct, the skill's rules, then the turn, in that order", () => {
    const record = skill({}, [file({ id: "f1", name: "source.md", kind: "reference" })]);
    const options = { rules: "Keep it formal.", guardrails: "Never name a brand.", criteria: "", testInputs: "Adult patient." };
    const { text, promptVersion } = buildSystemPrompt(record, options);
    expect(text).toBe(composePrompt("test-writer", buildSkillRules(record, options), buildTurn(record, options), FORMAT_INSTRUCTIONS).text);
    const at = [
      CONDUCT_LAYERS.governance.text.trim(),
      CONDUCT_LAYERS["test-writer"].text.trim(),
      FORMAT_INSTRUCTIONS,
      buildSkillRules(record, options),
      buildTurn(record, options),
    ].map((part) => text.indexOf(part.trim()));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(promptVersion).toBe(promptVersionFor("test-writer"));
    expect(promptVersion).toMatch(/^test-writer\/\d+\+gov\/\d+$/);
  });

  it("puts the page break and figure marker instructions outside the fenced layers, not in the conduct layers or the turn", () => {
    const { text } = buildSystemPrompt(skill(), NO_OPTIONS);
    expect(FORMAT_INSTRUCTIONS).toContain(`a line containing only ${PAGE_BREAK}`);
    expect(FORMAT_INSTRUCTIONS).toContain("a line containing only [[FIGURE Fn]]");
    // Instruction, so before the first fence; the turn and the skill rules are data and must not carry it.
    expect(text.indexOf(FORMAT_INSTRUCTIONS)).toBeGreaterThan(-1);
    expect(text.indexOf(FORMAT_INSTRUCTIONS)).toBeLessThan(text.indexOf("<<<skill-rules"));
    expect(buildTurn(skill(), NO_OPTIONS)).not.toContain(PAGE_BREAK);
    expect(CONDUCT_LAYERS["test-writer"].text).not.toContain(PAGE_BREAK);
    expect(CONDUCT_LAYERS["test-writer"].text).not.toContain("[[FIGURE");
  });

  it("no longer fixes the page count", () => {
    const record = skill();
    const everything = [buildSystemPrompt(record, NO_OPTIONS).text, REQUEST_TEXT].join("\n");
    expect(everything).not.toMatch(/exactly\s+\d+\s+pages?/i);
    expect(everything).not.toMatch(/\d-page/);
    expect(everything).not.toContain("1500 words");
    expect(everything).toContain("as much as the template or the skill's sections require");
  });

  it("sends the prompt as the system instruction and a short request as the user message", async () => {
    const genai = new MemoryGenAI();
    genai.script("# Title\n\nBody");
    const record = skill();
    await generateDocument({ genai, objects: new MemoryObjectStore() }, record, NO_OPTIONS_WITH_MODEL);
    const request = genai.requests[0];
    expect(request.systemInstruction).toBe(buildSystemPrompt(record, NO_OPTIONS).text);
    expect(textOf(request.contents)).toContain(REQUEST_TEXT);
    expect(textOf(request.contents)).not.toContain("Skill instructions (skill.md)");
  });

  it("falls back to the composed skill file", () => {
    const prompt = promptParts(skill(), NO_OPTIONS);
    expect(prompt).toContain("Writes a one-page dose brief.");
  });

  it("says no documents are attached when there are none", () => {
    const prompt = promptParts(skill(), NO_OPTIONS);
    expect(prompt).toContain("No supporting documents are attached. Use placeholders for every fact the skill needs.");
  });

  it("includes the tester's test case when given", () => {
    const prompt = promptParts(skill(), { ...NO_OPTIONS, testInputs: "Adult patient, moderate renal impairment." });
    expect(prompt).toContain("Test case from the SME tester. Treat these details as inputs for this run:\nAdult patient, moderate renal impairment.");
  });
});

describe("stripFence", () => {
  it("removes a wrapping code fence", () => {
    expect(stripFence("```markdown\n# Title\n\nBody\n```")).toBe("# Title\n\nBody");
  });
  it("leaves plain text alone", () => {
    expect(stripFence("# Title\n\nBody")).toBe("# Title\n\nBody");
  });
});

describe("fitPages", () => {
  // The page count is the model's own now (the template or the skill's sections decide it), so nothing is merged or split.
  it("keeps every page the model wrote, however many", () => {
    const reply = Array.from({ length: 5 }, (_, i) => `## Part ${i + 1}\n\nText ${i + 1}.`).join(`\n\n${PAGE_BREAK}\n\n`);
    const fitted = fitPages(reply);
    expect(pageCount(fitted)).toBe(5);
    expect(fitted).toBe(reply);
  });

  it("does not split a reply without page breaks", () => {
    const reply = "# Brief\n\n" + Array.from({ length: 6 }, (_, i) => `## Part ${i + 1}\n\n` + "word ".repeat(50)).join("\n\n");
    expect(fitPages(reply)).toBe(reply.trim());
    expect(pageCount(fitPages(reply))).toBe(1);
  });

  it("trims each page, drops empty ones and joins with one break", () => {
    expect(fitPages(`  # A\n\none  \n\n${PAGE_BREAK}\n\n   \n\n${PAGE_BREAK}\n\n## B\n\ntwo\n`)).toBe(`# A\n\none\n\n${PAGE_BREAK}\n\n## B\n\ntwo`);
  });
});

describe("buildRequestParts", () => {
  it("sends every supporting document, inlines the pdf, and never names the files", async () => {
    const objects = new MemoryObjectStore();
    const longMarkdown = "# Layout\n\n" + "Fixed wording line. ".repeat(400) + "END-OF-TEMPLATE";
    const files = [
      file({ id: "f1", name: "protocol.pdf", kind: "reference" }),
      file({ id: "f2", name: "layout.md", kind: "template" }),
      file({ id: "f3", name: "finished-example.docx", kind: "training", stage: "training" }),
      file({ id: "f4", name: "check-deck.pptx", kind: "validation", stage: "validation" }),
      file({ id: "f5", name: "sme-results.xlsx", kind: "test-result", stage: "testing" }),
    ];
    const record = skill({}, files);
    await objects.writeBytes(documentFilePath(record.id, "protocol.pdf"), Buffer.from("%PDF-1.4 protocol bytes"), "application/pdf");
    await objects.writeBytes(documentFilePath(record.id, "layout.md"), Buffer.from(longMarkdown), "text/markdown");
    await objects.writeBytes(documentFilePath(record.id, "finished-example.docx"), docxBytes("Example body from a finished brief."), "application/octet-stream");
    await objects.writeBytes(documentFilePath(record.id, "check-deck.pptx"), pptxBytes("Validation slide text."), "application/octet-stream");
    await objects.writeBytes(documentFilePath(record.id, "sme-results.xlsx"), Buffer.from("not a supporting document"), "application/octet-stream");

    const prompt = promptParts(record, NO_OPTIONS);
    const parts = await buildRequestParts(objects, record, prompt, requestFiles(record));
    const text = textOf(parts);
    const inline = inlineOf(parts);

    expect(text).toContain("4 supporting document(s) follow. Use all of them.");
    expect(inline.map((item) => item.mimeType)).toEqual(["application/pdf"]);
    expect(Buffer.from(inline[0].data, "base64").toString()).toBe("%PDF-1.4 protocol bytes");
    expect(text).toContain("Attached document 1 (Input");
    expect(text).toContain("(Template");
    expect(text).toContain("END-OF-TEMPLATE");
    expect(text).toContain("(Output example");
    expect(text).toContain("Example body from a finished brief.");
    expect(text).toContain("(Validation example");
    expect(text).toContain("Validation slide text.");
    expect(text).not.toContain("not a supporting document");
  });

  it("never lets the model see the creator's file names", async () => {
    const objects = new MemoryObjectStore();
    const files = [file({ id: "f1", name: "confidential-protocol-v7.md", kind: "reference" }), file({ id: "f2", name: "brand-layout.md", kind: "template" })];
    const record = skill({ skill_markdown: "" }, files);
    await objects.writeBytes(documentFilePath(record.id, "confidential-protocol-v7.md"), Buffer.from("Dose is 2 mg."), "text/markdown");
    await objects.writeBytes(documentFilePath(record.id, "brand-layout.md"), Buffer.from("Layout text."), "text/markdown");

    const prompt = promptParts(record, NO_OPTIONS);
    const text = textOf(await buildRequestParts(objects, record, prompt, requestFiles(record)));
    expect(text).toContain("Dose is 2 mg.");
    expect(text).toContain("Layout text.");
    expect(text).not.toContain("confidential-protocol-v7");
    expect(text).not.toContain("brand-layout");
    expect(text).not.toContain("## Documents");
  });

  it("sends only approved reference documents when sources are restricted", async () => {
    const objects = new MemoryObjectStore();
    const files = [file({ id: "f1", name: "approved-source.md", kind: "reference" }), file({ id: "f2", name: "layout.md", kind: "template" })];
    const record = skill({ restrict_sources: true }, files);
    await objects.writeBytes(documentFilePath(record.id, "approved-source.md"), Buffer.from("Approved dose is 2 mg."), "text/markdown");
    await objects.writeBytes(documentFilePath(record.id, "layout.md"), Buffer.from("Template text."), "text/markdown");

    const prompt = promptParts(record, NO_OPTIONS);
    const text = textOf(await buildRequestParts(objects, record, prompt, requestFiles(record)));
    expect(text).toContain("1 approved reference document(s) follow. Use only these.");
    expect(text).toContain("Approved dose is 2 mg.");
    expect(text).not.toContain("Template text.");
  });

  it("still lists a file the model cannot read", async () => {
    const objects = new MemoryObjectStore();
    const files = [file({ id: "f1", name: "diagram.gif", kind: "reference" })];
    const record = skill({}, files);
    await objects.writeBytes(documentFilePath(record.id, "diagram.gif"), Buffer.from("GIF89a"), "image/gif");

    const text = textOf(await buildRequestParts(objects, record, "prompt", requestFiles(record)));
    expect(text).toContain("Attached document 1 (Input");
    expect(text).toContain("cannot be read");
  });

  it("notes a file missing from storage", async () => {
    const objects = new MemoryObjectStore();
    const files = [file({ id: "f1", name: "gone.md", kind: "reference" })];
    const record = skill({}, files);

    const text = textOf(await buildRequestParts(objects, record, "prompt", requestFiles(record)));
    expect(text).toContain("This file is missing from storage.");
  });

  it("truncates a long extracted text with a note", async () => {
    const objects = new MemoryObjectStore();
    const files = [file({ id: "f1", name: "long.md", kind: "reference" })];
    const record = skill({}, files);
    await objects.writeBytes(documentFilePath(record.id, "long.md"), Buffer.from("x".repeat(150_050)), "text/markdown");

    const text = textOf(await buildRequestParts(objects, record, "prompt", requestFiles(record)));
    expect(text).toContain("[Truncated: the rest of this file was too long to send.]");
    expect(text).not.toContain("x".repeat(150_050));
  });
});

describe("generateDocument", () => {
  it("removes a wrapping code fence", async () => {
    const genai = new MemoryGenAI();
    genai.script("```markdown\n# Title\n\nBody\n```");
    const text = await generateDocument({ genai, objects: new MemoryObjectStore() }, skill(), { rules: "", guardrails: "", criteria: "", model: DEFAULT_DOCUMENT_MODEL });
    expect(text).toBe("# Title\n\nBody");
  });

  it("turns a model failure into a clear, non-leaking 502", async () => {
    const genai = new MemoryGenAI();
    genai.script(new Error("Reauthentication is needed. Please run gcloud auth application-default login"));
    await expect(
      generateDocument({ genai, objects: new MemoryObjectStore() }, skill(), { rules: "", guardrails: "", criteria: "", model: DEFAULT_DOCUMENT_MODEL }),
    ).rejects.toMatchObject({ status: 502, code: "document_model_unavailable" });
  });

  it("maps a timeout-flavored failure to 504", async () => {
    const genai = new MemoryGenAI();
    genai.script(new Error("deadline exceeded"));
    await expect(
      generateDocument({ genai, objects: new MemoryObjectStore() }, skill(), { rules: "", guardrails: "", criteria: "", model: DEFAULT_DOCUMENT_MODEL }),
    ).rejects.toMatchObject({ status: 504, code: "document_model_timeout" });
  });

  it("treats an empty reply as an error", async () => {
    const genai = new MemoryGenAI();
    genai.script("   ");
    await expect(
      generateDocument({ genai, objects: new MemoryObjectStore() }, skill(), { rules: "", guardrails: "", criteria: "", model: DEFAULT_DOCUMENT_MODEL }),
    ).rejects.toMatchObject({ status: 502, code: "document_model_empty" });
  });

  it("logs the raw model failure (module/skill/model/status) without leaking it in the thrown error", async () => {
    const genai = new MemoryGenAI();
    const secret = "Permission denied on resource '//aiplatform.googleapis.com/projects/my-project'";
    genai.script(new GenAIError(502, secret));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record = skill();
    const userText = { rules: "USER_RULES_MARKER keep it formal", guardrails: "USER_GUARD_MARKER", criteria: "USER_CRITERIA_MARKER", testInputs: "USER_INPUTS_MARKER" };
    await expect(
      generateDocument({ genai, objects: new MemoryObjectStore() }, record, { ...userText, model: DEFAULT_DOCUMENT_MODEL }),
    ).rejects.toMatchObject({ status: 502, code: "document_model_unavailable" });
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(secret);
    expect(logged[0]).toContain(record.id);
    expect(logged[0]).toContain(DEFAULT_DOCUMENT_MODEL);
    for (const marker of ["USER_RULES_MARKER", "USER_GUARD_MARKER", "USER_CRITERIA_MARKER", "USER_INPUTS_MARKER"]) expect(logged[0]).not.toContain(marker);
  });
});

function makeTestDeps(genai: MemoryGenAI, objects = new MemoryObjectStore()) {
  return makeDeps(testConfig(), new MemoryDatabase(), { objects, genai, now: () => CLOCK });
}

describe("addIteration", () => {
  it("resolves the default model, generates, and snapshots the recipe onto the record it mutates - without persisting anything", async () => {
    const genai = new MemoryGenAI();
    genai.script("# Title\n\nBody one.\n\n[[PAGE BREAK]]\n\n## Two\n\nBody two.\n\n[[PAGE BREAK]]\n\n## Three\n\nBody three.");
    const db = new MemoryDatabase();
    const deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai, now: () => CLOCK });
    const record = skill();

    const next = await addIteration(deps, record, { rules: "Keep it formal." });
    expect(next).toBe(record); // mutates and returns the same record
    expect(next.iterations).toHaveLength(1);
    const iteration = next.iterations[0];
    expect(pageCount(iteration.output)).toBe(3);
    expect(iteration.model).toBe(DEFAULT_DOCUMENT_MODEL);
    expect(iteration.rules).toBe("Keep it formal.");
    expect(iteration.generated_by).toBe("");
    expect(iteration.prompt_version).toBe(promptVersionFor("test-writer"));
    expect(next.instructions).toBe("Keep it formal."); // owner run snapshots the recipe

    // addIteration only builds the document; the caller (service.ts's runIteration)
    // persists the row and writes the example object, the same split files.ts uses.
    expect(db.rows.get("skill_versions") ?? []).toHaveLength(0);
    expect(await deps.objects.list("")).toHaveLength(0);
  });

  it("rejects a model it cannot call with 400 before calling the model, and records nothing", async () => {
    const genai = new MemoryGenAI();
    const deps = makeTestDeps(genai);
    const record = skill();

    await expect(addIteration(deps, record, { model: "claude-opus-5.5" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_model",
      message: "That model is not available for test documents.",
    });
    expect(record.iterations).toHaveLength(0);
    expect(genai.requests).toHaveLength(0);
  });

  it("uses a supplied output as-is, without calling the model", async () => {
    const genai = new MemoryGenAI();
    const deps = makeTestDeps(genai);
    const record = skill();

    const next = await addIteration(deps, record, { output: "# Already written" });
    expect(next.iterations[0].output).toBe("# Already written");
    expect(next.iterations[0].model).toBe("");
    // Not written from a prompt, so no version is claimed for it.
    expect(next.iterations[0].prompt_version).toBeUndefined();
    expect(genai.requests).toHaveLength(0);
  });
});

describe("writeExample", () => {
  it("writes the generated text to example_0N/<artifact name>.md with a trailing newline", async () => {
    const objects = new MemoryObjectStore();
    const record = skill({ name: "Dose Brief", version: "01" });
    record.iterations.push({ id: "it1", output: "", rules: "", guardrails: "", criteria: "", model: "", generated_by: "", test_inputs: "", input_files: [], created_at: "", generated_for: "" });

    await writeExample(objects, record, "# Title\n\nBody");

    const key = examplePath(record.id, exampleFolder(1), artifactName(record));
    expect(await objects.readText(key)).toBe("# Title\n\nBody\n");
  });

  it("does not add a second newline when the output already ends with one", async () => {
    const objects = new MemoryObjectStore();
    const record = skill({ name: "Dose Brief", version: "01" });
    record.iterations.push({ id: "it1", output: "", rules: "", guardrails: "", criteria: "", model: "", generated_by: "", test_inputs: "", input_files: [], created_at: "", generated_for: "" });

    await writeExample(objects, record, "# Title\n\nBody\n");

    const key = examplePath(record.id, exampleFolder(1), artifactName(record));
    expect(await objects.readText(key)).toBe("# Title\n\nBody\n");
  });
});

describe("SME tester inputs", () => {
  const CREATOR_FACT = "Creator source: dose is 2 mg.";
  const TEST_CASE = "Adult patient, moderate renal impairment.";

  function reviewSkill(files: SkillFile[] = []) {
    return skill(
      { status: "mvp-review", testers: [{ email: SARAH, name: "Sarah Chen" }] },
      [file({ id: "c1", name: "creator-source.md", kind: "reference" }), file({ id: "c2", name: "layout.md", kind: "template" }), ...files],
    );
  }

  it("gives a tester only the documents they uploaded, never the creator's and never another tester's", () => {
    const sarahCase = file({ id: "t1", name: "sme-case.md", kind: "test-input", stage: "testing", uploaded_by: SARAH });
    const record = reviewSkill([sarahCase]);
    expect(requestFiles(record, SARAH).map((item) => item.name)).toEqual(["sme-case.md"]);
    expect(requestFiles(record, JORDAN)).toEqual([]);
    expect(requestFiles(record).map((item) => item.name)).toEqual(["creator-source.md", "layout.md"]);
    expect(testerInputs(record, SARAH)).toHaveLength(1);
    expect(testerInputs(record, JORDAN)).toHaveLength(0);
  });

  it("uses a tester's template and still withholds every creator file", () => {
    const smeLayout = file({ id: "t1", name: "sme-layout.md", kind: "test-template", stage: "testing", uploaded_by: SARAH });
    const record = reviewSkill([smeLayout]);
    expect(requestFiles(record, SARAH).map((item) => item.name)).toEqual(["sme-layout.md"]);
  });

  it("generates with the tester's own inputs, leaves the creator's recipe untouched, and records generated_by", async () => {
    const sarahCase = file({ id: "t1", name: "sme-case.md", kind: "test-input", stage: "testing", uploaded_by: SARAH });
    const record = reviewSkill([sarahCase]);
    const genai = new MemoryGenAI();
    genai.script("Body");
    const objects = new MemoryObjectStore();
    await objects.writeBytes(documentFilePath(record.id, "creator-source.md"), Buffer.from(CREATOR_FACT), "text/markdown");
    await objects.writeBytes(documentFilePath(record.id, "layout.md"), Buffer.from("Template layout text."), "text/markdown");
    await objects.writeBytes(documentFilePath(record.id, "sme-case.md"), Buffer.from("SME case: patient on 4 mg."), "text/markdown");
    const deps = makeTestDeps(genai, objects);

    const next = await addIteration(deps, record, { rules: "Tester rewrite.", test_inputs: TEST_CASE }, { email: SARAH, name: "Sarah Chen" });

    const prompt = promptText(genai.requests[0]);
    expect(prompt).toContain("SME case: patient on 4 mg.");
    expect(prompt).toContain(TEST_CASE);
    expect(prompt).not.toContain("Template layout text.");
    expect(prompt).not.toContain(CREATOR_FACT);
    expect(prompt).toContain("all of them the SME tester's own test documents");

    const iteration = next.iterations[0];
    expect(iteration.generated_by).toBe("Sarah Chen");
    expect(iteration.test_inputs).toBe(TEST_CASE);
    expect(iteration.input_files).toEqual(["sme-case.md"]);
    expect(iteration.prompt_version).toBe(promptVersionFor("test-writer"));
    // A tester's rules override never reaches the recipe or the generation call.
    expect(next.instructions).toBe("Keep a dose table.");
    expect(prompt).not.toContain("Tester rewrite.");
  });

  it("does not send the creator's files when the tester uploaded none", async () => {
    const record = reviewSkill();
    const genai = new MemoryGenAI();
    genai.script("Body");
    const objects = new MemoryObjectStore();
    await objects.writeBytes(documentFilePath(record.id, "creator-source.md"), Buffer.from(CREATOR_FACT), "text/markdown");
    const deps = makeTestDeps(genai, objects);

    const next = await addIteration(deps, record, {}, { email: SARAH, name: "Sarah Chen" });
    const prompt = promptText(genai.requests[0]);
    expect(prompt).not.toContain(CREATOR_FACT);
    expect(prompt).toContain("No supporting documents are attached.");
    expect(next.iterations[0].input_files).toEqual([]);
  });
});
