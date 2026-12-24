// The outline item's template mapping (D2): with a Word template bound, a mapping where every section matches exactly
// one heading is settled as it is; one with a section the template has no heading for, a section two headings match,
// or a heading no section covers is proposed until the colleague accepts it. Accepting stores each section's
// template_anchor, which the Word export then follows. The template's map is kept in memory once read, so the state
// reads no bytes after. Synthetic templates only.
import { beforeEach, describe, expect, it } from "vitest";
import { computeIntake, MATCHED_TEMPLATE_NOTE, mappedTemplate, runGate } from "@/lib/intake";
import { MemoryObjectStore } from "@/server/data/gcs";
import type { HttpError } from "@/server/errors";
import { mapTemplate } from "@/server/render/templateMap";
import { forgetTemplateMaps, mapSections } from "@/server/render/templateMapping";
import { confirmTemplateMapping, intakeOf, intakeWithMapping, templateMappingHint } from "@/server/skills/intake";
import { creatorFiles, documentFilePath } from "@/server/skills/workspace";
import { SkillRecord, type SkillFile } from "@/shared/api/skills";
import { CSR_BODY, heading, p, templateDocx } from "../render/templateFixtures";

const RULE = (text: string) => `**Expectation:** ${text}\n**Sources:** the XY-0001 protocol\n**If missing:** Leave a visible placeholder.`;
const TEMPLATE: SkillFile = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", content_type: "docx", size: 1, uploaded_by: "maya.patel@example.com" };
const INPUT: SkillFile = { ...TEMPLATE, id: "r1", name: "xy-0001-protocol.pdf", kind: "reference" };
const section = (name: string) => ({ name, content: RULE(`Write ${name}.`) });

const skill = (names: string[], extra: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "csr",
    name: "CSR Writer",
    owner: "maya.patel@example.com",
    document_type: "Clinical study report",
    description: "Writes the XY-0001 study report.",
    guardrails: "Never invent a value.",
    files: [TEMPLATE, INPUT],
    sections: names.map(section),
    ...extra,
  });

// A template whose headings are exactly these.
const exact = (names: string[]) => templateDocx(names.flatMap((name) => [heading(1, name), p("BodyText", `[Insert ${name}]`)]));

// The store, counting the reads of every object.
async function stored(bytes = templateDocx(CSR_BODY)) {
  const objects = new MemoryObjectStore();
  await objects.writeBytes(documentFilePath("csr", TEMPLATE.name), bytes, "application/octet-stream");
  const reads: string[] = [];
  const readBytes = objects.readBytes.bind(objects);
  const readText = objects.readText.bind(objects);
  objects.readBytes = async (key) => (reads.push(key), readBytes(key));
  objects.readText = async (key) => (reads.push(key), readText(key));
  return { objects, reads };
}

const outline = (state: ReturnType<typeof intakeOf>) => state.items.find((item) => item.id === "outline")!;

beforeEach(() => forgetTemplateMaps());

describe("the outline item when every section matches exactly one heading", () => {
  const names = ["Introduction", "Safety", "Conclusions"];

  it("is settled without an Accept, with a note, and never holds a run", async () => {
    const { objects } = await stored(exact(names));
    const record = skill(names);
    const item = outline(await intakeWithMapping(objects, record));
    expect(item.status).toBe("satisfied");
    expect(item.value_summary).toBe(`3 sections: Introduction, Safety, Conclusions; ${MATCHED_TEMPLATE_NOTE}`);
    expect(runGate(intakeOf(record))?.item).not.toBe("outline");
    // Not a change to the skill: nothing is written to it.
    expect(record.sections.every((entry) => !entry.metadata?.template_anchor)).toBe(true);
  });

  it("reopens for a section added since that the template has no heading for", async () => {
    const { objects } = await stored(exact(names));
    const item = outline(await intakeWithMapping(objects, skill([...names, "Pharmacokinetics"])));
    expect(item.status).toBe("proposed");
    expect(item.proposal?.value).toContain("not in the template: Pharmacokinetics");
  });
});

describe("the outline item when the mapping needs a person", () => {
  it("is proposed for a section with no heading and headings with no section, listing both, and holds a run", async () => {
    const { objects } = await stored();
    const record = skill(["Introduction", "Safety", "Pharmacokinetics"]);
    const state = await intakeWithMapping(objects, record);
    const item = outline(state);
    expect(item).toMatchObject({ status: "proposed", proposable: true });
    expect(item.proposal?.value).toBe(
      "2 of 3 sections match a heading of CSR Template.docx; not in the template: Pharmacokinetics; template headings with no section: 2. Study Design, 2.1 Study Population, 4. Conclusions, 5. Appendix",
    );
    expect(item.value_summary).toContain("the mapping to CSR Template.docx is not confirmed yet");
    expect(item.question).toContain("Accept the mapping, or tell me the sections or headings left unmapped are intentional.");
    expect(runGate(state)).toMatchObject({ item: "outline" });
    // Every reader of the state sees the same outline once the template is read.
    expect(outline(intakeOf(record)).status).toBe("proposed");
  });

  it("is proposed for a heading no section covers, though every section matches", async () => {
    const { objects } = await stored(exact(["Introduction", "Safety", "Appendix"]));
    const item = outline(await intakeWithMapping(objects, skill(["Introduction", "Safety"])));
    expect(item.status).toBe("proposed");
    expect(item.proposal?.value).toContain("template headings with no section: 3. Appendix");
  });

  it("is proposed for a section two headings match", async () => {
    const { objects } = await stored(exact(["Introduction", "Safety", "Safety"]));
    const item = outline(await intakeWithMapping(objects, skill(["Introduction", "Safety", "Safety Listings"])));
    expect(item.status).toBe("proposed");
    expect(item.proposal?.value).toContain("matching two headings: Safety");
  });

  it("is settled once accepted, and reopens for a section added since", async () => {
    const { objects } = await stored();
    const confirmed = await confirmTemplateMapping(objects, skill(["Introduction", "Safety", "Pharmacokinetics"]));
    expect(outline(await intakeWithMapping(objects, confirmed)).status).toBe("satisfied");
    const added = { ...confirmed, sections: [...confirmed.sections, { name: "Conclusions", content: RULE("Conclude."), metadata: null }] };
    expect(outline(intakeOf(added)).status).toBe("proposed");
  });
});

describe("the outline item while the template's mapping is not known", () => {
  it("is settled, as before, so an unread or unreadable template never holds a run", async () => {
    const record = skill(["Introduction", "Pharmacokinetics"]);
    expect(outline(intakeOf(record)).status).toBe("satisfied");
    expect(outline(computeIntake(record, creatorFiles(record), [])).status).toBe("satisfied");
    const empty = new MemoryObjectStore();
    expect(outline(await intakeWithMapping(empty, record)).status).toBe("satisfied");
    expect(await templateMappingHint(empty, record)).toBeUndefined();
  });

  it("needs no mapping without a Word template, and is unsatisfied with no sections", () => {
    expect(outline(intakeOf(skill(["Introduction"], { files: [INPUT, { ...TEMPLATE, name: "layout.pdf" }] }))).status).toBe("satisfied");
    expect(mappedTemplate([{ ...TEMPLATE, name: "layout.pdf" }])).toBeUndefined();
    expect(outline(intakeOf(skill([]))).status).toBe("unsatisfied");
  });
});

describe("reading the template for the intake state", () => {
  it("reads it once: a second read of the state performs no object read", async () => {
    const { objects, reads } = await stored();
    const record = skill(["Introduction", "Pharmacokinetics"]);
    await intakeWithMapping(objects, record);
    expect(reads.length).toBeGreaterThan(0);
    reads.length = 0;
    expect(outline(await intakeWithMapping(objects, record)).status).toBe("proposed");
    expect(reads).toEqual([]);
  });
});

describe("accepting the mapping", () => {
  it("stores each section's heading, and index null for one the template has no heading for", async () => {
    const { objects } = await stored();
    const next = await confirmTemplateMapping(objects, skill(["Introduction", "Safety", "Pharmacokinetics"]));
    expect(next.sections.map((entry) => entry.metadata?.template_anchor)).toEqual([
      { file_id: "t1", index: 0, heading: "1. Introduction", key: "introduction" },
      { file_id: "t1", index: 3, heading: "3. Safety", key: "safety" },
      { file_id: "t1", index: null, heading: "", key: "" },
    ]);
  });

  it("keeps a section's other metadata, and leaves the record it was given unchanged", async () => {
    const { objects } = await stored();
    const record = skill([], { sections: [{ name: "Introduction", content: RULE("Introduce."), metadata: { source_mapping: [{ source: "protocol" }] } }] });
    const next = await confirmTemplateMapping(objects, record);
    expect(next.sections[0].metadata).toMatchObject({ source_mapping: [{ source: "protocol" }], template_anchor: { index: 0 } });
    expect(record.sections[0].metadata?.template_anchor).toBeUndefined();
  });

  it("holds a renamed section to the heading it was accepted under", async () => {
    const { objects } = await stored();
    const confirmed = await confirmTemplateMapping(objects, skill(["Introduction", "Safety"]));
    const renamed = { ...confirmed, sections: confirmed.sections.map((entry, index) => (index === 0 ? { ...entry, name: "Background" } : entry)) };
    expect(mapSections(mapTemplate(templateDocx(CSR_BODY))!, renamed, "t1").byId.get("background")).toBe(0);
  });

  it("is refused without a Word template, or with one that cannot be read", async () => {
    const objects = new MemoryObjectStore();
    const refused = async (record: SkillRecord) => (await confirmTemplateMapping(objects, record).catch((error: unknown) => error)) as HttpError;
    expect(await refused(skill(["Introduction"], { files: [] }))).toMatchObject({ status: 422, code: "intake_decision_invalid", message: "There is no Word template to map the sections to." });
    expect((await refused(skill(["Introduction"]))).message).toBe("The template could not be read as a Word document, so its headings cannot be mapped.");
  });
});
