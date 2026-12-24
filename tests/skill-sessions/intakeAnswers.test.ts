// The colleague's answers in the chat to the item the Builder just asked, recorded by the server from the message
// itself (never left to the model): a "there is none" in words settles a declinable item, and a yes to the mapping
// question confirms the mapping through the checklist's own decision. Once recorded, the item is settled, so the
// validator (R1) refuses asking it again and the service's own fallback never asks it. Synthetic skills only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { forgetTemplateMaps } from "@/server/render/templateMapping";
import { runUserTurn } from "@/server/skill-sessions/chat";
import { affirmsAsk } from "@/server/skill-sessions/turn";
import { applyAnswers, intakeOf, refusesInWords, warmTemplateMapping } from "@/server/skills/intake";
import { documentFilePath } from "@/server/skills/workspace";
import { INTAKE_DEFS } from "@/lib/intake";
import { SkillRecord, type IntakeItemId, type SkillMessage } from "@/shared/api/skills";
import { CSR_BODY, templateDocx } from "../render/templateFixtures";
import { testConfig } from "../support/env";

const NOW = new Date("2026-10-12T09:00:00.000Z");
const RULE = "**Expectation:** The section.\n**Sources:** The input packet.\n**If missing:** Leave a placeholder.";
const question = (id: IntakeItemId): string => INTAKE_DEFS.find((def) => def.id === id)!.question;
const opening = (id: IntakeItemId): string => question(id).slice(0, 48).toLowerCase();
const ask = (id: IntakeItemId, text = question(id)) => ({ item: id, question: text, why_it_matters: "The skill needs it." });

function makeTestDeps() {
  const objects = new MemoryObjectStore();
  const genai = new MemoryGenAI();
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { objects, genai, now: () => NOW });
  return { deps, objects, genai };
}

// A skill with everything a run always needs but no sections, so the outline is the service's own next question.
const settled = (overrides: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "s1",
    owner: "maya.patel@example.com",
    name: "Protocol skill",
    document_type: "Protocol",
    description: "Writes a study protocol for authors.",
    intake_ledger: [{ item: "template", decision: "no_template", by: "maya.patel@example.com", at: "2026-10-01T00:00:00.000Z" }],
    ...overrides,
  });

type Deps = ReturnType<typeof makeTestDeps>["deps"];
const turnOf = (deps: Deps) => (record: SkillRecord, text: string) => runUserTurn(deps, record, text, "gemini-2.5-flash", { retry: false, now: NOW });
const conductLine = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => JSON.parse(String(call[0]))).filter((line) => line.at === "skill-sessions/chat.runUserTurn").at(-1);
const decisions = (record: SkillRecord) => (record.intake_ledger ?? []).map((entry) => [entry.item, entry.decision]);
const status = (record: SkillRecord, messages: SkillMessage[], id: IntakeItemId) => intakeOf(record, messages).items.find((item) => item.id === id)!.status;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  forgetTemplateMaps();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe("refusesInWords", () => {
  it("reads the session's phrasings, and the courtesies around them, as a refusal", () => {
    for (const text of [
      "I have none. Please proceed.",
      "I do not have one",
      "none",
      "no example",
      "we don't have one",
      "We don’t have one.",
      "I already told you I do not have one.",
      "No, I have none, thanks.",
      "There is no finished example.",
    ]) {
      expect(refusesInWords(text, "output_example"), text).toBe(true);
    }
    expect(refusesInWords("We have no template", "template")).toBe(true);
    expect(refusesInWords("no restrictions", "does_not_do")).toBe(true);
    expect(refusesInWords("We don't have any test files.", "test_inputs")).toBe(true);
  });

  it("never reads a refusal that names another item as an answer to the one asked", () => {
    const cross: Array<[string, IntakeItemId]> = [
      ["no template", "output_example"],
      ["we don't have a template", "output_example"],
      ["no restrictions", "output_example"],
      ["no test inputs", "output_example"],
      ["no example", "template"],
      ["no restrictions", "template"],
      ["we don't have a sample", "template"],
      ["no input documents", "template"],
      ["no example", "does_not_do"],
      ["no template", "does_not_do"],
      ["no test files", "does_not_do"],
      ["no example", "test_inputs"],
      ["no template", "test_inputs"],
      ["no limits", "test_inputs"],
    ];
    for (const [text, item] of cross) expect(refusesInWords(text, item), `${text} after ${item}`).toBe(false);
  });

  it("never reads a message that says more, asks or affirms as a refusal", () => {
    for (const text of [
      "No, I have one, attaching it now.",
      "I have one",
      "Do I need one?",
      "I have none of the sources yet, but here is the outline: Summary, Safety.",
      "None of the sections apply to children.",
      "Please proceed.",
      "",
    ]) {
      expect(refusesInWords(text, "output_example"), text).toBe(false);
    }
  });
});

describe("affirmsAsk", () => {
  it("reads the session's mapping answers as a yes", () => {
    for (const text of ["Confirmed please proceed", "Yes they map like that, proceed.", "yes", "Correct.", "That's right, go ahead"]) expect(affirmsAsk(text), text).toBe(true);
  });
  it("still reads a plain yes as a yes", () => {
    for (const text of ["Yes.", "yes please", "that's right", "That’s right."]) expect(affirmsAsk(text), text).toBe(true);
  });
  it("never reads a yes that carries anything else as a yes", () => {
    for (const text of [
      "Yes, put Pharmacokinetics under Introduction",
      "correct, apart from Pharmacokinetics",
      "yes, if you think so",
      "Yes, though Pharmacokinetics should be its own heading",
      "yes, swap them",
      "yes, swap sections 2 and 3",
      "Yes, merge Safety and Toxicology",
      "yes, split Dosing into two",
      "Yes, Pharmacokinetics goes under Safety",
      "Yes for the first one",
      "yes maybe",
      "Yes. Also Toxicology should be a heading",
      "ok",
      "please proceed",
      "Yes, if the template is approved",
      "yes, when the reviewer agrees",
      "Yes unless Safety moves",
      "yes provided the headings stay",
      "Yes as long as Device Handling stays last",
      "yes, only if nothing else changes",
      "Yes once the template is final",
      "yes after the review",
      "Yes but check Safety",
      "yes except Device Handling",
      "Yes, assuming the template is current",
      "yes depending on the reviewer",
      "Yes, because the template is approved",
    ]) {
      expect(affirmsAsk(text), text).toBe(false);
    }
  });
  it("never reads a yes with a change, a condition, a negation or a question in it", () => {
    for (const text of ["Yes but move Pharmacokinetics under Safety", "ok, not yet", "Yes, rename section 2", "yes?", "I don't think so", "No"]) expect(affirmsAsk(text), text).toBe(false);
  });
});

describe("a refusal in words to the item the Builder just asked", () => {
  const PHRASES = ["I have none. Please proceed.", "I do not have one", "none", "no example", "we don't have one", "I already told you I do not have one."];

  for (const phrase of PHRASES) {
    it(`"${phrase}" after the output-example ask settles it, and the next turn cannot ask it again`, async () => {
      const { deps, genai } = makeTestDeps();
      const turn = turnOf(deps);
      genai.script(JSON.stringify({ assistant_message: `Noted. ${question("output_example")}`, asks: [ask("output_example")] }));
      const first = await turn(settled(), "It writes a study protocol.");
      expect(first.messages.at(-1)?.asks).toEqual(["output_example"]);

      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const second = await turn(first.skill, phrase);
      expect(decisions(second.skill)).toContainEqual(["output_example", "declined"]);
      expect(status(second.skill, second.messages, "output_example")).toBe("declined");
      // Recorded in the turn's own write: the stored record holds it.
      expect(decisions((await deps.skills.get("s1"))!)).toContainEqual(["output_example", "declined"]);

      // The model asks it again: refused (R1). No repair is scripted, so the service's own reply is used, and it asks
      // the next open item instead.
      genai.script(JSON.stringify({ assistant_message: `The draft is ready for review. ${question("output_example")}`, asks: [ask("output_example")] }));
      const third = await turn(second.skill, "Add a section called Objectives.");
      const line = conductLine(warn);
      expect(line.reasons).toContain("reask_satisfied");
      expect(line.reasons).toContain("fallback_turn");
      expect(third.assistantMessage.toLowerCase()).not.toContain(opening("output_example"));
      expect(third.messages.at(-1)?.asks).not.toContain("output_example");
      expect(decisions(third.skill).filter(([item]) => item === "output_example")).toHaveLength(1);
    });
  }

  it("a model turn that also reports the decline records it once, with no reason code for it", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask("output_example")] }));
    const first = await turn(settled(), "It writes a study protocol.");
    const reported = { item: "output_example", status: "declined", value_summary: "", evidence: { kind: "user_turn", ref: "I have none. Please proceed." } };
    genai.script(JSON.stringify({ assistant_message: "I noted that there is no finished example document.", intake_delta: [reported] }));
    const second = await turn(first.skill, "I have none. Please proceed.");
    expect(decisions(second.skill).filter(([item]) => item === "output_example")).toEqual([["output_example", "declined"]]);
    const line = conductLine(warn);
    expect(line.reasons).not.toContain("decision_without_user_turn");
    expect(line.reasons).not.toContain("decision_not_allowed");
  });

  it("settles what this skill should not do, the template and the input documents the same way", async () => {
    const cases: Array<{ id: IntakeItemId; record: SkillRecord; text: string; decision: string }> = [
      { id: "does_not_do", record: settled(), text: "I have none.", decision: "declined" },
      { id: "template", record: settled({ intake_ledger: [] }), text: "we don't have one", decision: "no_template" },
      { id: "test_inputs", record: settled(), text: "I do not have one. Please proceed.", decision: "declined" },
    ];
    for (const { id, record, text, decision } of cases) {
      const { deps, genai } = makeTestDeps();
      const turn = turnOf(deps);
      genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask(id)] }));
      const first = await turn(record, "It writes a study protocol.");
      expect(first.messages.at(-1)?.asks, id).toEqual([id]);
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const second = await turn(first.skill, text);
      expect(decisions(second.skill), id).toContainEqual([id, decision]);
      genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask(id)] }));
      const third = await turn(second.skill, "Add a section called Objectives.");
      expect(conductLine(warn).reasons, id).toContain("reask_satisfied");
      expect(third.messages.at(-1)?.asks, id).not.toContain(id);
    }
  });

  it("does nothing when no declinable item was just asked", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    // The reply asked about the sections, which no refusal settles.
    genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask("outline")] }));
    const first = await turn(settled(), "It writes a study protocol.");
    expect(first.messages.at(-1)?.asks).toEqual(["outline"]);
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const second = await turn(first.skill, "I have none. Please proceed.");
    expect(decisions(second.skill)).toEqual([["template", "no_template"]]);

    // With no Builder reply at all, the parser records nothing either.
    const fresh = settled();
    applyAnswers(fresh, "I do not have one", NOW, []);
    expect(decisions(fresh)).toEqual([["template", "no_template"]]);
  });
});

describe("a yes in the chat to the Builder's mapping question", () => {
  const TEMPLATE = { id: "t1", name: "NCO Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
  // A section the template has no heading for, so the mapping needs the colleague; the template outline itself was
  // already accepted by card (the session's one ledger entry).
  const mapped = () =>
    settled({
      name: "NCO Small Molecule / Large Molecule",
      document_type: "Nonclinical Overview",
      files: [TEMPLATE],
      sections: [
        { name: "Introduction", content: RULE },
        { name: "Pharmacokinetics", content: RULE },
      ],
      intake_ledger: [{ item: "template_outline", decision: "confirmed", by: "maya.patel@example.com", at: "2026-10-12T08:00:00.000Z", ref: TEMPLATE.name }],
    });
  const MAPPING = "Do the sections map to the template like this? Introduction matches a heading; Pharmacokinetics is not in the template.";

  async function asked(): Promise<{ deps: Deps; genai: MemoryGenAI; first: Awaited<ReturnType<ReturnType<typeof turnOf>>> }> {
    const { deps, genai, objects } = makeTestDeps();
    await objects.writeBytes(documentFilePath("s1", TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
    const record = mapped();
    // The page's read of the skill reads the template (service.ts loadDetail); the chat turn then sees the mapping.
    await warmTemplateMapping(objects, record);
    expect(status(record, [], "outline")).toBe("proposed");
    genai.script(JSON.stringify({ assistant_message: MAPPING, asks: [ask("outline", MAPPING)] }));
    const first = await turnOf(deps)(record, "Use the NCO template.");
    expect(first.messages.at(-1)?.asks).toEqual(["outline"]);
    expect(first.messages.at(-1)?.confirms ?? []).toEqual([]);
    return { deps, genai, first };
  }

  for (const yes of ["Confirmed please proceed", "Yes they map like that, proceed."]) {
    it(`"${yes}" records the mapping as the checklist's Accept does, in the turn's write, and it is not asked again`, async () => {
      const { deps, genai, first } = await asked();
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const second = await turnOf(deps)(first.skill, yes);
      expect(decisions(second.skill)).toContainEqual(["outline", "confirmed"]);
      expect(status(second.skill, second.messages, "outline")).toBe("satisfied");
      const stored = (await deps.skills.get("s1"))!;
      expect(stored.sections.map((section) => (section.metadata?.template_anchor as { file_id?: string; index: number | null }).index)).toEqual([0, null]);
      expect(decisions(stored)).toContainEqual(["outline", "confirmed"]);
      // The model was told the mapping was applied.
      expect(String(genai.requests[1].systemInstruction)).toContain("the mapping of the sections to the template");

      genai.script(JSON.stringify({ assistant_message: MAPPING, asks: [ask("outline", MAPPING)] }));
      const third = await turnOf(deps)(second.skill, "Add a section called Toxicology.");
      expect(conductLine(warn).reasons).toContain("reask_satisfied");
      expect(third.assistantMessage).not.toContain("Do the sections map to the template");
      expect(third.messages.at(-1)?.asks).not.toContain("outline");
    });
  }

  it("records nothing for a yes with a change in it, or a yes to a reply that asked something else", async () => {
    const { deps, genai, first } = await asked();
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const second = await turnOf(deps)(first.skill, "Yes but move Pharmacokinetics under Introduction");
    expect(decisions(second.skill)).not.toContainEqual(["outline", "confirmed"]);
    expect(second.skill.sections.some((section) => section.metadata?.template_anchor)).toBe(false);

    genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask("guardrails")] }));
    const third = await turnOf(deps)(second.skill, "Add the standard rules.");
    expect(third.messages.at(-1)?.asks).toEqual(["guardrails"]);
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const fourth = await turnOf(deps)(third.skill, "yes");
    expect(decisions(fourth.skill)).not.toContainEqual(["outline", "confirmed"]);
  });
});

describe("the template's own proposals after its outline is accepted", () => {
  const TEMPLATE_MD = { id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" };
  const HEADINGS = ["1.0 Introduction", "t", "2.0 Pharmacology", "t", "3.0 Pharmacokinetics", "t", "4.0 Toxicology", "t"].join("\n");

  async function acceptOutline(name: string): Promise<string[]> {
    const { deps, genai, objects } = makeTestDeps();
    const record = SkillRecord.parse({ id: "s1", owner: "maya.patel@example.com", name, document_type: "Nonclinical Overview", files: [TEMPLATE_MD] });
    await objects.writeText(documentFilePath(record.id, TEMPLATE_MD.name), HEADINGS, "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await turnOf(deps)(record, "draft from the template");
    expect(first.messages.at(-1)?.suggestions?.map((item) => item.action)).toContain("template_outline");
    genai.script(JSON.stringify({ assistant_message: "I used the template's sections." }));
    const second = await turnOf(deps)(first.skill, "yes");
    expect(second.skill.sections.map((section) => section.name)).toEqual(["Introduction", "Pharmacology", "Pharmacokinetics", "Toxicology"]);
    expect(second.skill.name).toBe(name);
    return (second.messages.at(-1)?.pending_confirmations ?? []).map((item) => `${item.field}:${item.to}`);
  }

  it("proposes no rename to the template's title for a skill the colleague has already named", async () => {
    const held = await acceptOutline("NCO Small Molecule / Large Molecule");
    expect(held.filter((entry) => entry.startsWith("name:"))).toEqual([]);
  });

  it("still proposes a name from the template for a skill that has none yet", async () => {
    const held = await acceptOutline("Untitled skill");
    expect(held).toContain("name:Nonclinical Overview");
  });
});

describe("an answer to what this skill should not do", () => {
  it("is held as the record's do_not_use field, shown done, and no ledger decision (a value is not a decision)", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask("does_not_do")] }));
    const first = await turn(settled(), "It writes a study protocol.");
    genai.script(JSON.stringify({ assistant_message: "I recorded the restrictions.", do_not_use: "Not for clinical study reports or label summaries." }));
    const second = await turn(first.skill, "It should not be used for clinical study reports or label summaries.");
    expect(second.skill.do_not_use).toBe("Not for clinical study reports or label summaries.");
    const item = intakeOf(second.skill, second.messages).items.find((entry) => entry.id === "does_not_do")!;
    expect(item).toMatchObject({ status: "satisfied", source: "record", evidence_ref: "field:do_not_use" });
    expect(decisions(second.skill)).toEqual([["template", "no_template"]]);
  });
});

describe("a reply that is not a plain yes, or refuses another item, records nothing through the turn", () => {
  const TEMPLATE = { id: "t1", name: "NCO Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
  const record = () =>
    settled({
      files: [TEMPLATE],
      sections: [
        { name: "Introduction", content: RULE },
        { name: "Pharmacokinetics", content: RULE },
      ],
      intake_ledger: [],
    });

  for (const reply of [
    "Yes, put Pharmacokinetics under Introduction",
    "correct, apart from Pharmacokinetics",
    "yes, if you think so",
    "Yes, though Pharmacokinetics should be its own heading",
    "yes, swap them",
  ]) {
    it(`"${reply}" to the mapping question confirms nothing`, async () => {
      const { deps, genai, objects } = makeTestDeps();
      await objects.writeBytes(documentFilePath("s1", TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
      genai.script(JSON.stringify({ assistant_message: "Do the sections map like this?", asks: [ask("outline", "Do the sections map to the template like this?")] }));
      const first = await turnOf(deps)(record(), "Use the NCO template.");
      expect(first.messages.at(-1)?.asks).toEqual(["outline"]);
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const second = await turnOf(deps)(first.skill, reply);
      expect(decisions(second.skill)).not.toContainEqual(["outline", "confirmed"]);
      expect(second.skill.sections.some((section) => section.metadata?.template_anchor)).toBe(false);
    });
  }

  const cross: Array<[IntakeItemId, string, Record<string, unknown>]> = [
    ["output_example", "no template", {}],
    ["output_example", "we don't have a template", {}],
    ["template", "no example", { intake_ledger: [] }],
    ["template", "no restrictions", { intake_ledger: [] }],
  ];
  for (const [asked, reply, overrides] of cross) {
    it(`"${reply}" after the ${asked} ask does not settle ${asked} by a decline`, async () => {
      const { deps, genai } = makeTestDeps();
      genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [ask(asked)] }));
      const first = await turnOf(deps)(settled(overrides), "It writes a study protocol.");
      expect(first.messages.at(-1)?.asks).toEqual([asked]);
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const second = await turnOf(deps)(first.skill, reply);
      const before = decisions(first.skill).length;
      const added = decisions(second.skill).slice(before);
      expect(added.filter(([item]) => item === asked && asked !== "template")).toEqual([]);
      if (asked === "template") expect(added).toEqual([]);
    });
  }
});

describe("the template is read at most once per turn", () => {
  const TEMPLATE = { id: "t1", name: "NCO Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
  const record = () => settled({ files: [TEMPLATE], sections: [{ name: "Introduction", content: RULE }, { name: "Pharmacokinetics", content: RULE }] });

  // Two turns, and the reads of the template's object and of its map beside it in each. The turn also reads the
  // attached files for the model (excerpts, attachments, the outline offer); those are the same whatever the mapping,
  // so the mapping's own cost is the difference from a turn that has the map in memory.
  async function twoTurns(readable: boolean): Promise<number[]> {
    forgetTemplateMaps();
    const { deps, genai, objects } = makeTestDeps();
    if (readable) await objects.writeBytes(documentFilePath("s1", TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
    const reads: string[] = [];
    const readBytes = objects.readBytes.bind(objects);
    const readText = objects.readText.bind(objects);
    objects.readBytes = async (key) => (reads.push(key), readBytes(key));
    objects.readText = async (key) => (reads.push(key), readText(key));
    const counts: number[] = [];
    let skill = record();
    for (const text of ["Add a section called Safety.", "Add a section called Toxicology."]) {
      reads.length = 0;
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      skill = (await turnOf(deps)(skill, text)).skill;
      counts.push(reads.filter((key) => key.includes(TEMPLATE.name) || key.includes("template-map")).length);
    }
    return counts;
  }

  it("a missing template costs one read per turn; a readable one is read once, then not again", async () => {
    const [cold, warm] = await twoTurns(true);
    const [missingOne, missingTwo] = await twoTurns(false);
    // Readable: the first turn reads the bytes and the map beside them once; the next turn reads neither.
    expect(cold - warm).toBe(2);
    // Missing: one failed read of the bytes per turn, not one per place the turn derives the intake.
    expect(missingOne - warm).toBe(1);
    expect(missingTwo - warm).toBe(1);
  });
});
