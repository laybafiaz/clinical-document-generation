import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { applyTurnFileRoles, runUserTurn } from "@/server/skill-sessions/chat";
import { testConfig } from "../support/env";
import { applyChange, holdChanges, notTemplateNote, pendingChanges } from "@/server/skill-sessions/confirm";
import { applyFileRoles, mentionNotes, TEMPLATE_UNCLEAR, WORKBOOK_NOTE } from "@/server/skill-sessions/sources";
import { createHash } from "node:crypto";
import { EXTRACT_MEDIA_TYPES } from "@/server/agents/contract";
import { extractCachePath } from "@/server/skills/extract";
import { documentFilePath } from "@/server/skills/workspace";
import { applyAnswers } from "@/server/skills/intake";
import { SkillRecord } from "@/shared/api/skills";

const skill = () =>
  SkillRecord.parse({
    id: "s1", name: "S1", owner: "maya.patel@example.com",
    files: [
      { id: "a", name: "SRD_2_Long term use (UC).docx", kind: "reference", stage: "creation", uploaded_by: "maya.patel@example.com" },
      { id: "b", name: "USPI.pdf", kind: "reference", stage: "creation", uploaded_by: "maya.patel@example.com" },
      { id: "c", name: "Congress_Material_01.pdf", kind: "training", stage: "creation", uploaded_by: "maya.patel@example.com" },
    ],
  });
const kinds = (record: SkillRecord) => record.files.map((file) => file.kind);

describe("what the attached files are, from the chat", () => {
  it("keeps an output file named in an earlier message when the next says all the others are inputs, over any guess", () => {
    const record = skill();
    applyFileRoles(record, "the srd_2 long term use is the outputfile");
    expect(kinds(record)).toEqual(["training", "reference", "training"]);
    applyFileRoles(record, "all other are input");
    // The congress file was only guessed an output; the SRD was named one.
    expect(kinds(record)).toEqual(["training", "reference", "reference"]);
  });

  it("sets the roles the model read from the message, by the file's name with or without its extension", () => {
    const record = skill();
    applyTurnFileRoles(record, [
      { file: "SRD_2_Long term use (UC)", role: "output" },
      { file: "congress_material_01.PDF", role: "input" },
      { file: "not attached.pdf", role: "template" },
    ]);
    expect(kinds(record)).toEqual(["training", "reference", "reference"]);
  });
});

describe("what the attached files are, as a chat turn reads them", () => {
  const files = [
    { id: "a", name: "Visit notes.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" },
    { id: "b", name: "Final report.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" },
  ];
  const record = (overrides: Record<string, unknown> = {}) =>
    SkillRecord.parse({ id: "s1", name: "QZ visit report", owner: "maya.patel@example.com", document_type: "Visit report", description: "Writes the visit report.", files, ...overrides });
  const deps = () => makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI(), now: () => new Date("2026-10-11T09:00:00.000Z") });
  const turn = (d: Deps, skill: SkillRecord, text: string, extra: Record<string, unknown> = {}) => runUserTurn(d, skill, text, "gemini-2.5-flash", { retry: false, now: d.now(), ...extra });
  const script = (d: Deps, reply: Record<string, unknown>) => (d.genai as MemoryGenAI).script(JSON.stringify(reply));
  const kindOf = (skill: SkillRecord, name: string) => skill.files.find((file) => file.name === name)?.kind;
  const quiet = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(quiet);
    vi.spyOn(console, "error").mockImplementation(quiet);
  });
  afterEach(() => vi.restoreAllMocks());

  it("holds a role the message does not state for the colleague's yes, then applies it", async () => {
    const d = deps();
    script(d, { assistant_message: "Noted.", file_roles: [{ file: "Final report.md", role: "output" }] });
    const first = await turn(d, record(), "Here are my files.");
    expect(kindOf(first.skill, "Final report.md")).toBe("reference");
    const [held] = first.messages.at(-1)?.pending_confirmations ?? [];
    expect(held).toMatchObject({ field: "file_role", section: "Final report.md", from: "input", to: "output", status: "open" });
    expect(first.assistantMessage).toContain("Shall I mark Final report.md as the output file?");
    script(d, { assistant_message: "Done." });
    const second = await turn(d, first.skill, "yes");
    expect(kindOf(second.skill, "Final report.md")).toBe("training");
    expect(second.skill.files.find((file) => file.name === "Final report.md")).toMatchObject({ kind_chosen: true });
  });

  it("sets a role at once when the message names the file and the role", async () => {
    const d = deps();
    script(d, { assistant_message: "Noted.", file_roles: [{ file: "Final report.md", role: "template" }] });
    const first = await turn(d, record(), "Use Final report as the template layout.");
    expect(kindOf(first.skill, "Final report.md")).toBe("template");
    expect((first.messages.at(-1)?.pending_confirmations ?? []).filter((change) => change.field === "file_role")).toEqual([]);
  });

  it("never changes a role the colleague chose with the selector, and keeps a choice made after a role was held", async () => {
    const d = deps();
    const chosen = record({ files: [files[0], { ...files[1], kind: "template", kind_chosen: true }] });
    script(d, { assistant_message: "Noted.", file_roles: [{ file: "Final report.md", role: "output" }] });
    const first = await turn(d, chosen, "Here are my files.");
    expect(kindOf(first.skill, "Final report.md")).toBe("template");
    expect(first.messages.at(-1)?.pending_confirmations ?? []).toEqual([]);

    script(d, { assistant_message: "Noted.", file_roles: [{ file: "Visit notes.md", role: "output" }] });
    const second = await turn(d, first.skill, "And the notes.");
    expect(second.messages.at(-1)?.pending_confirmations?.[0]).toMatchObject({ field: "file_role", section: "Visit notes.md" });
    // The selector sets the file a template before the yes: the yes keeps that choice.
    Object.assign(second.skill.files[0], { kind: "template", kind_chosen: true });
    script(d, { assistant_message: "Done." });
    const third = await turn(d, second.skill, "yes");
    expect(kindOf(third.skill, "Visit notes.md")).toBe("template");
    expect(third.assistantMessage).toContain("Visit notes.md is already marked the template, so I kept that.");
  });
});

describe("a workbook is never the template, through any held or direct change", () => {
  const book = { id: "w", name: "Batches.xlsx", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" };
  const layout = { id: "l", name: "Layout.docx", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" };
  const record = () =>
    SkillRecord.parse({ id: "s1", name: "QZ batch summary", owner: "maya.patel@example.com", document_type: "Batch summary", description: "Summarises the batches.", files: [book, layout] });
  const deps = () => makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI(), now: () => new Date("2026-10-11T09:00:00.000Z") });
  const turn = (d: Deps, skill: SkillRecord, text: string) => runUserTurn(d, skill, text, "gemini-2.5-flash", { retry: false, now: d.now() });
  const script = (d: Deps, reply: Record<string, unknown>) => (d.genai as MemoryGenAI).script(JSON.stringify(reply));
  const kindOf = (skill: SkillRecord, name: string) => skill.files.find((file) => file.name === name)?.kind;
  const hooks = { rename: () => undefined, sectionSettings: () => [], inputSection: () => [] };
  const NOTE = notTemplateNote("Batches.xlsx");

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("holds no card for a workbook as the template, and says why, while a Word file is still held", () => {
    const asked = [{ field: "template" as const, from: "", to: "Batches.xlsx", reason: "It has the layout." }];
    expect(pendingChanges(record(), [], asked)).toEqual({ pending: [], codes: ["bad_confirmation"], notes: [NOTE] });
    const word = pendingChanges(record(), [], [{ field: "template" as const, from: "", to: "Layout.docx", reason: "" }]);
    expect(word.pending).toEqual([expect.objectContaining({ field: "template", to: "Layout.docx" })]);
    expect(word.notes).toEqual([]);
  });

  it("answers a direct request to bind a workbook with why, and binds nothing", () => {
    const skill = record();
    const change = { id: "x:pc-1", field: "template", section: "", from: "", to: "Batches.xlsx", reason: "", status: "open" };
    expect(applyChange(skill, change, hooks)).toEqual([NOTE]);
    const role = { id: "x:pc-2", field: "file_role", section: "Batches.xlsx", from: "input", to: "template", reason: "", status: "open" };
    expect(applyChange(skill, role, hooks)).toEqual([NOTE]);
    expect(skill.files.map((file) => file.kind)).toEqual(["reference", "reference"]);
  });

  it("the Builder's reply says so when its turn asks to make a workbook the template, rather than dropping it", async () => {
    const d = deps();
    script(d, { assistant_message: "Shall I use the workbook as the template?", pending_confirmations: [{ field: "template", from: "", to: "Batches.xlsx", reason: "It has the layout." }] });
    const first = await turn(d, record(), "Here are the batches.");
    expect(first.messages.at(-1)?.pending_confirmations ?? []).toEqual([]);
    expect(first.assistantMessage).toContain(NOTE);
    expect(kindOf(first.skill, "Batches.xlsx")).toBe("reference");
  });

  it.each([
    ["neither file roles nor confirmations", { assistant_message: "Noted." }],
    ["the template as a file role", { assistant_message: "Done.", file_roles: [{ file: "Batches.xlsx", role: "template" }] }],
    ["the template as a confirmation", { assistant_message: "Shall I?", pending_confirmations: [{ field: "template", from: "", to: "Batches.xlsx", reason: "You said so." }] }],
  ])("when only the colleague's message names a workbook the template, the reply says why once, whatever the model replies: %s", async (_label, reply) => {
    const d = deps();
    script(d, reply);
    const first = await turn(d, record(), "Use Batches.xlsx as the template.");
    expect(kindOf(first.skill, "Batches.xlsx")).toBe("reference");
    expect(first.messages.at(-1)?.pending_confirmations ?? []).toEqual([]);
    expect(first.assistantMessage.split(NOTE).length - 1).toBe(1);
  });

  it("names the workbook the message's clause makes a template, with the Word file it also names bound", () => {
    const skill = record();
    const refused: string[] = [];
    applyFileRoles(skill, "Batches and Layout are the templates.", refused);
    expect(refused).toEqual(["Batches.xlsx"]);
    expect(skill.files.map((file) => file.kind)).toEqual(["reference", "template"]);
  });

  it("the reply says so when the colleague names a workbook the template, and the file stays an input", async () => {
    const d = deps();
    script(d, { assistant_message: "Done.", file_roles: [{ file: "Batches.xlsx", role: "template" }] });
    const first = await turn(d, record(), "Use Batches.xlsx as the template.");
    expect(kindOf(first.skill, "Batches.xlsx")).toBe("reference");
    expect(first.messages.at(-1)?.pending_confirmations ?? []).toEqual([]);
    expect(first.assistantMessage).toContain(NOTE);
  });
});

describe("a lone attached file and the word template", () => {
  const lone = (kind = "reference") => SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", files: [{ id: "a", name: "Visit notes.md", kind, stage: "creation", uploaded_by: "" }] });

  it.each(["This type has no template.", "There is no template for it.", "We do it without a template.", "We don't have a template.", "It is not a template."])(
    "never makes the file the template when the message says there is none: %s",
    (text) => {
      const record = lone();
      applyFileRoles(record, text);
      expect(kinds(record)).toEqual(["reference"]);
    },
  );

  it("still makes the lone file the template when the message says it is one", () => {
    const record = lone();
    applyFileRoles(record, "Here is our template.");
    expect(kinds(record)).toEqual(["template"]);
  });

  it("lets a naming of the file win over the lone-file guess", () => {
    const record = lone();
    applyFileRoles(record, "Visit notes is an input; the template comes later.");
    expect(kinds(record)).toEqual(["reference"]);
    expect(record.files[0]).toMatchObject({ kind_chosen: true });
  });

  it("keeps the role the colleague gave a lone file when the message is not about it", () => {
    const record = lone("training");
    applyFileRoles(record, "This type has no template.");
    expect(kinds(record)).toEqual(["training"]);
  });
});

describe("a turn's file role is the colleague's only when their words give that file that role", () => {
  const files = [
    { id: "a", name: "Visit notes.md", kind: "training", stage: "creation", uploaded_by: "" },
    { id: "b", name: "Final report.md", kind: "reference", stage: "creation", uploaded_by: "" },
  ];
  const turnOf = (roles: Array<{ file: string; role: string }>) => ({ name: "", description: "", sections: [], file_roles: roles });

  it("holds a role the message gives another file: 'Visit notes is an input and Final report is the output'", () => {
    const record = SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", files });
    const text = "Visit notes is an input and Final report is the output";
    const wrong = turnOf([{ file: "Visit notes.md", role: "template" }]);
    expect(holdChanges(record, wrong, text)).toEqual([expect.objectContaining({ field: "file_role", section: "Visit notes.md", to: "template" })]);
    expect(wrong.file_roles).toEqual([]);
    const right = turnOf([{ file: "Visit notes.md", role: "input" }, { file: "Final report.md", role: "output" }]);
    expect(holdChanges(record, right, text)).toEqual([]);
    expect(right.file_roles).toEqual([{ file: "Visit notes.md", role: "input" }, { file: "Final report.md", role: "output" }]);
  });

  it("never makes a file named template the template when the message says there is none", () => {
    const record = SkillRecord.parse({
      id: "s1",
      name: "S1",
      owner: "maya.patel@example.com",
      files: [
        { id: "a", name: "template.docx", kind: "reference", stage: "creation", uploaded_by: "" },
        { id: "b", name: "Visit notes.md", kind: "reference", stage: "creation", uploaded_by: "" },
      ],
    });
    applyFileRoles(record, "This type has no template.");
    expect(kinds(record)).toEqual(["reference", "reference"]);
    applyFileRoles(record, "Here are the files.");
    expect(kinds(record)).toEqual(["template", "reference"]);
  });
});

describe("a file's role read from the clause that names it", () => {
  const files = ["Visit notes.md", "Final report.md", "data.md"].map((name, index) => ({ id: `f${index}`, name, kind: "reference", stage: "creation", uploaded_by: "" }));
  const record = () => SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", files });
  const held = (text: string, file: string, role: string) => {
    const turn = { name: "", description: "", sections: [], file_roles: [{ file, role }] };
    return holdChanges(record(), turn, text).length === 1 && turn.file_roles.length === 0;
  };

  it.each([
    ["Visit notes.md is not the output.", "Visit notes.md", "output"],
    ["Visit notes.md isn't the output.", "Visit notes.md", "output"],
    ["Visit notes.md is never the output file.", "Visit notes.md", "output"],
    ["a.md is the output.", "data.md", "output"],
    ["Here are the examples: Visit notes.md.", "Visit notes.md", "output"],
    ["Visit notes is an input and Final report is the output", "Visit notes.md", "output"],
    ["Visit notes is an input, Final report is the output", "Visit notes.md", "output"],
  ])("holds the role: %s (%s as %s)", (text, file, role) => {
    expect(held(text, file, role)).toBe(true);
  });

  it.each([
    ["Final report.md is the output.", "Final report.md", "output"],
    ["Visit notes is an input and Final report is the output", "Final report.md", "output"],
    ["data.md is a source document.", "data.md", "input"],
    ["Use Final report as the template layout.", "Final report.md", "template"],
  ])("applies the role the clause gives: %s (%s as %s)", (text, file, role) => {
    expect(held(text, file, role)).toBe(false);
  });
});

describe("what a message says about a template, for a lone attached file", () => {
  const lone = () => SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", files: [{ id: "a", name: "Visit notes.md", kind: "reference", stage: "creation", uploaded_by: "" }] });
  const noTemplate = (record: SkillRecord) => (record.intake_ledger ?? []).some((entry) => entry.item === "template" && entry.decision === "no_template");
  const read = (text: string) => {
    const record = lone();
    applyFileRoles(record, text);
    applyAnswers(record, text, new Date("2026-10-11T09:00:00.000Z"), []);
    return { kind: record.files[0].kind, recorded: noTemplate(record), note: mentionNotes(record, text) };
  };

  it.each(["We don't use a template.", "We do not use a template.", "It doesn't use a template.", "There isn't a template.", "This type has no template."])(
    "labels nothing and records no template: %s",
    (text) => {
      expect(read(text)).toMatchObject({ kind: "reference", recorded: true });
    },
  );

  it("labels nothing and records nothing for a question", () => {
    expect(read("Is there a template?")).toMatchObject({ kind: "reference", recorded: false });
  });

  it("labels nothing, records nothing and asks which, when the message both denies and affirms a template", () => {
    expect(read("No template for section 3, but this is the template.")).toEqual({ kind: "reference", recorded: false, note: TEMPLATE_UNCLEAR });
  });

  it("still labels the lone file when the message says it is the template", () => {
    expect(read("Here is our template.")).toMatchObject({ kind: "template", recorded: false });
  });
});

describe("roles listed together for several files", () => {
  it("holds every role when one clause names two files: 'Visit report.md and Visit notes.md are the output and the template'", () => {
    const files = ["Visit report.md", "Visit notes.md"].map((name, index) => ({ id: `v${index}`, name, kind: "reference", stage: "creation", uploaded_by: "" }));
    const record = SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", files });
    const turn = { name: "", description: "", sections: [], file_roles: [{ file: "Visit notes.md", role: "output" }, { file: "Visit report.md", role: "template" }] };
    const held = holdChanges(record, turn, "Visit report.md and Visit notes.md are the output and the template");
    expect(held.map((change) => [change.section, change.to])).toEqual([["Visit notes.md", "output"], ["Visit report.md", "template"]]);
    expect(turn.file_roles).toEqual([]);
  });
});

describe("a workbook attached in the Builder's chat reaches the model, never skipped", () => {
  const SKILL_ID = "s1";
  const book = { id: "w", name: "Batches.xlsx", kind: "reference", stage: "creation", content_type: "xlsx", size: 11, uploaded_by: "" };
  const bytes = Buffer.from("PK workbook");
  const record = () => SkillRecord.parse({ id: SKILL_ID, name: "QZ batch summary", owner: "maya.patel@example.com", document_type: "Batch summary", description: "Summarises the batches.", files: [book] });
  const TEXT = "[[page 1]]\n\n# Results\n\n| Batch | Assay |\n| --- | --- |\n| XY-1234-01 | 99.5 |";

  async function deps(cached: boolean) {
    const objects = new MemoryObjectStore();
    await objects.writeBytes(documentFilePath(SKILL_ID, book.name), bytes, "application/octet-stream");
    if (cached) {
      const result = { contract: "docgen-extract", version: "1.2", fileName: book.name, mediaType: EXTRACT_MEDIA_TYPES.xlsx, pages: 1, text: TEXT, truncated: false, images: [], charts: [], warnings: [] };
      await objects.writeText(extractCachePath(SKILL_ID, book), JSON.stringify({ sha256: createHash("sha256").update(bytes).digest("hex"), result }), "application/json");
    }
    const genai = new MemoryGenAI();
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    return { d: makeDeps(testConfig(), new MemoryDatabase(), { objects, genai, now: () => new Date("2026-10-11T09:00:00.000Z") }), genai };
  }
  const sent = (genai: MemoryGenAI) => genai.requests[0];

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("as its cells, a sheet to a page, once a test run has read it", async () => {
    const { d, genai } = await deps(true);
    await runUserTurn(d, record(), "Here are the batch results.", "gemini-2.5-flash", { retry: false, now: d.now() });
    const request = JSON.stringify(sent(genai));
    expect(request).toContain(JSON.stringify(`### Batches.xlsx (reference)\n${TEXT}`).slice(1, -1));
    expect(sent(genai).contents.filter((part) => "inlineData" in part)).toEqual([]);
  });

  it("by its name and why, before any run has read it", async () => {
    const { d, genai } = await deps(false);
    await runUserTurn(d, record(), "Here are the batch results.", "gemini-2.5-flash", { retry: false, now: d.now() });
    expect(JSON.stringify(sent(genai))).toContain(JSON.stringify(`### Batches.xlsx (reference)\n${WORKBOOK_NOTE}`).slice(1, -1));
    expect(sent(genai).contents.filter((part) => "inlineData" in part)).toEqual([]);
  });
});
