// The server's Word export of a test document, written into the skill's own template
// (GET /api/skills/{skillId}/iterations/{iterationId}/export): who may read it, and 409 no_template when the skill
// has no Word template, so the browser builds the file instead.
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { pixelsToPng } from "@/server/skills/figures";
import { capped } from "@/server/render/templateExport";
import { documentFilePath } from "@/server/skills/workspace";
import { SKILL_EXPORT_REPORT_HEADER, SkillRecord } from "@/shared/api/skills";
import { GET as exportDocument } from "../../src/app/api/skills/[skillId]/iterations/[iterationId]/export/route";
import { CSR_BODY, heading, p, templateDocx, templateParts } from "../render/templateFixtures";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const PNG = pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(90), false)!;

const unit = (sectionId: string, heading: string, contentMd: string) => ({ sectionId, heading, kind: "evidence", status: "FILLED_CITED", contentMd, citations: [], note: "", agent: "", sources: [], sourceNote: "", hash: "", generatedIn: "" });
const iteration = (id: string, extra: Record<string, unknown>) => ({
  id,
  output: "# PK Brief\n\n## Introduction\n\nIntro.",
  rules: "",
  guardrails: "",
  criteria: "",
  model: "",
  generated_by: "",
  test_inputs: "",
  input_files: [],
  created_at: "",
  engine: "agents",
  ...extra,
});

async function seed(files: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  await deps.skills.append(
    SkillRecord.parse({
      id: "s1",
      name: "PK Brief",
      owner: roster.maya.email,
      status: "mvp-review",
      description: "Writes a PK brief.",
      testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
      files,
      iterations: [
        iteration("it-owner", {
          units: [unit("introduction", "Introduction", "The owner's introduction."), unit("pharmacokinetics", "Pharmacokinetics", "Exposure rose.")],
          output: "# PK Brief\n\n## Introduction\n\nThe owner's introduction.\n\n## Pharmacokinetics\n\nExposure rose.",
        }),
        iteration("it-sarah", { generated_by: roster.sarah.name, generated_by_email: roster.sarah.email, units: [unit("introduction", "Introduction", "Sarah's introduction.")] }),
        iteration("it-model", { engine: undefined, output: "# PK Brief\n\n## Study Design\n\nWritten in one call.\n\n[[PAGE BREAK]]\n\n## Safety\n\nNo events." }),
      ],
      ...extra,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
}

const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI() });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.objects.writeBytes(documentFilePath("s1", "CSR Template.docx"), templateDocx(CSR_BODY), "application/octet-stream");
});
afterEach(() => setDeps(undefined));

const get = (cookie: string, iterationId: string, query = "?format=docx") =>
  exportDocument(request(`/api/skills/s1/iterations/${iterationId}/export${query}`, "GET", cookie), withParams({ skillId: "s1", iterationId }));

const documentOf = async (response: Response) => new TextDecoder().decode(unzipBounded(new Uint8Array(await response.arrayBuffer()))!["word/document.xml"]);
const reportOf = (response: Response) => JSON.parse(decodeURIComponent(response.headers.get(SKILL_EXPORT_REPORT_HEADER)!));

describe("the Word export of a test document", () => {
  it("writes the owner's document into the skill's template, as a Word file with a safe name", async () => {
    await seed([TEMPLATE]);
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''PK_Brief_Document_1.docx");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const report = reportOf(response);
    expect(report).toEqual({
      template_file_id: "t1",
      templates: 1,
      basis: "sections",
      matched: 1,
      unmatched_sections: ["Pharmacokinetics"],
      unmatched_headings: ["2. Study Design", "2.1 Study Population", "3. Safety", "4. Conclusions", "5. Appendix"],
    });
    const xml = await documentOf(response);
    expect(xml).toContain("The owner&apos;s introduction.");
    expect(xml).toContain("Clinical Study Report Template");
  });

  it("uses the most recent template when the skill has several, and says so", async () => {
    await deps.objects.writeBytes(documentFilePath("s1", "Newer.docx"), templateDocx([heading(1, "Introduction"), p("BodyText", "[Insert]")]), "application/octet-stream");
    await seed([TEMPLATE, { ...TEMPLATE, id: "t2", name: "Newer.docx" }]);
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(reportOf(response)).toMatchObject({ template_file_id: "t2", templates: 2, unmatched_headings: [] });
  });

  it("matches a document written in one call by the headings of its page", async () => {
    await seed([TEMPLATE]);
    const response = await get(roster.cookie(roster.maya), "it-model");
    expect(response.status).toBe(200);
    expect(reportOf(response)).toMatchObject({ basis: "page", matched: 2 });
    expect(await documentOf(response)).toContain("Written in one call.");
  });

  it("embeds a figure placed in a section, from the stored figure", async () => {
    const figure = "![Figure 1 from study.docx](/api/skills/s1/files/f2/figures/1)\n\n*Source: [study.docx](/api/skills/s1/files/f2)*";
    await deps.objects.writeBytes("skills/s1/figures/f2/1.png", PNG, "image/png");
    await deps.objects.writeBytes(documentFilePath("s1", "Figures.docx"), templateDocx([heading(1, "Supportive Figures"), p("BodyText", "[Insert figures]")]), "application/octet-stream");
    await seed([{ ...TEMPLATE, name: "Figures.docx" }, { id: "f2", name: "study.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }], {
      iterations: [
        iteration("it-fig", {
          units: [unit("figures", "Supportive Figures", "See below.")],
          output: `# PK Brief\n\n## Supportive Figures\n\nSee below.\n\n${figure}`,
        }),
      ],
    });
    const response = await get(roster.cookie(roster.maya), "it-fig");
    const parts = unzipBounded(new Uint8Array(await response.arrayBuffer()))!;
    expect(parts["word/media/docgen-figure-1.png"]).toEqual(new Uint8Array(PNG));
    expect(new TextDecoder().decode(parts["word/document.xml"])).toContain("<w:drawing>");
  });
});

describe("who may export a test document", () => {
  // A tester's own template, as they upload it (stage testing, kind test-template).
  const sarahTemplate = () => ({ id: "t9", name: "Sarah Template.docx", kind: "test-template", stage: "testing", uploaded_by: roster.sarah.email });
  const storeSarahTemplate = (body = CSR_BODY) => deps.objects.writeBytes(documentFilePath("s1", "Sarah Template.docx"), templateDocx(body), "application/octet-stream");

  it("lets a tester export only their own document, through their own test template", async () => {
    await storeSarahTemplate();
    await seed([TEMPLATE, sarahTemplate()]);
    const own = await get(roster.cookie(roster.sarah), "it-sarah");
    expect(own.status).toBe(200);
    expect(own.headers.get("content-disposition")).toContain("PK_Brief_Document_1.docx");
    expect(reportOf(own)).toMatchObject({ template_file_id: "t9", templates: 1 });
    expect(await documentOf(own)).toContain("Sarah&apos;s introduction.");
    expect((await get(roster.cookie(roster.sarah), "it-owner")).status).toBe(404);
  });

  it("uses the skill's template for a tester only when it is one of the tester's files", async () => {
    await seed([{ ...TEMPLATE, stage: "testing" }]);
    const response = await get(roster.cookie(roster.sarah), "it-sarah");
    expect(response.status).toBe(200);
    expect(reportOf(response)).toMatchObject({ template_file_id: "t1" });
  });

  it("refuses a tester's export with no_template when the only template is the creator's, so the browser builds the file", async () => {
    await seed([TEMPLATE]);
    const response = await get(roster.cookie(roster.sarah), "it-sarah");
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("no_template");
    // The owner still exports through it.
    expect((await get(roster.cookie(roster.maya), "it-owner")).status).toBe(200);
  });

  it("shows a tester a figure from the creator's files only as a line naming no file, in the section text as in its figures", async () => {
    const figure = "![Figure 1 from study.docx](/api/skills/s1/files/f2/figures/1)\n\n*Source: [study.docx](/api/skills/s1/files/f2)*";
    // A figure block with its caption in the section's own text, and a bare image whose alt text names the file.
    const inText =
      "See below.\n\n![Figure 2 from study.docx](/api/skills/s1/files/f2/figures/2)\n\n*Source: [study.docx](/api/skills/s1/files/f2)*\n\n![chart from study.docx](/api/skills/s1/files/f2/figures/3)";
    await deps.objects.writeBytes("skills/s1/figures/f2/1.png", PNG, "image/png");
    await storeSarahTemplate([heading(1, "Supportive Figures"), p("BodyText", "[Insert figures]")]);
    await seed([TEMPLATE, sarahTemplate(), { id: "f2", name: "study.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }], {
      iterations: [
        iteration("it-sarah-fig", {
          generated_by: roster.sarah.name,
          generated_by_email: roster.sarah.email,
          units: [unit("figures", "Supportive Figures", inText)],
          output: `# PK Brief\n\n## Supportive Figures\n\n${inText}\n\n${figure}`,
        }),
      ],
    });
    const response = await get(roster.cookie(roster.sarah), "it-sarah-fig");
    expect(response.status).toBe(200);
    const parts = unzipBounded(new Uint8Array(await response.arrayBuffer()))!;
    const xml = new TextDecoder().decode(parts["word/document.xml"]);
    expect(xml).toContain("Figure 1 from a skill document.");
    expect(xml).toContain("Figure 2 from a skill document.");
    expect(xml).toContain("A figure is not available here.");
    expect(xml).not.toContain("study.docx");
    expect(Object.keys(parts).some((name) => name.startsWith("word/media/"))).toBe(false);
  });

  it("lets a reviewing business administrator export only the document attached to the publication request", async () => {
    await seed([TEMPLATE], { publication_document: "it-owner" });
    expect((await get(roster.cookie(roster.jordan), "it-owner")).status).toBe(200);
    expect((await get(roster.cookie(roster.jordan), "it-model")).status).toBe(404);
  });

  it("refuses anyone else, and anyone not signed in", async () => {
    await seed([TEMPLATE]);
    const other = await get(roster.cookie(roster.sam), "it-owner");
    expect(other.status).toBe(403);
    expect((await other.json()).error.code).toBe("skill_not_visible");
    expect((await get("", "it-owner")).status).toBe(401);
  });

  it("is not found for a document the skill does not have", async () => {
    await seed([TEMPLATE]);
    const missing = await get(roster.cookie(roster.maya), "nope");
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("iteration_not_found");
  });
});

describe("a skill with no Word template", () => {
  it("is refused with 409 no_template, so the browser builds the file", async () => {
    await seed([]);
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("no_template");
  });

  it("is refused the same way when its template is not a Word file, or cannot be read", async () => {
    await seed([{ ...TEMPLATE, id: "t3", name: "Template.pdf" }]);
    expect((await (await get(roster.cookie(roster.maya), "it-owner")).json()).error.code).toBe("no_template");
    await deps.objects.writeBytes(documentFilePath("s1", "CSR Template.docx"), strToU8("not a zip"), "application/octet-stream");
    await deps.skills.append({ ...(await deps.skills.get("s1"))!, files: [TEMPLATE] } as SkillRecord, [], { writeKind: "manual_save", createdBy: "" });
    expect((await (await get(roster.cookie(roster.maya), "it-owner")).json()).error.code).toBe("no_template");
  });

  it("is refused the same way when the template's document part is not well-formed XML", async () => {
    const broken = zipSync({ ...templateParts(CSR_BODY), "word/document.xml": strToU8('<w:document xmlns:w="x"><w:body><w:p></w:body></w:document>') });
    await deps.objects.writeBytes(documentFilePath("s1", "CSR Template.docx"), broken, "application/octet-stream");
    await seed([TEMPLATE]);
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("no_template");
  });

  it("refuses a format other than Word", async () => {
    await seed([TEMPLATE]);
    const response = await get(roster.cookie(roster.maya), "it-owner", "?format=pdf");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("unsupported_format");
  });
});

describe("the export report", () => {
  it("keeps its lists short enough for a response header", () => {
    const many = Array.from({ length: 53 }, (_, at) => `Heading ${at + 1}`);
    const shown = capped(many);
    expect(shown).toHaveLength(51);
    expect(shown.at(-1)).toBe("and 3 more");
    expect(capped(["x".repeat(200)])[0]).toHaveLength(120);
  });
});
