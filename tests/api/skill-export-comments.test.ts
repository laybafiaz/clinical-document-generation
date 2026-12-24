// A test document's server export (GET /api/skills/{skillId}/iterations/{iterationId}/export) with the template's
// guidance as comments by default, the owner's instruction-text setting, the comments the viewer is shown carried
// into word/comments.xml, the template the run followed, and a tester's own template read from their folder.
// Synthetic skills and templates only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { skillFilePath, documentFilePath } from "@/server/skills/workspace";
import { SKILL_EXPORT_REPORT_HEADER, SkillRecord } from "@/shared/api/skills";
import { GET as exportDocument } from "../../src/app/api/skills/[skillId]/iterations/[iterationId]/export/route";
import { strToU8, zipSync } from "fflate";
import { CSR_BODY, heading, p, templateDocx, templateParts } from "../render/templateFixtures";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

const unit = (sectionId: string, heading: string, contentMd: string) => ({ sectionId, heading, kind: "evidence", status: "FILLED_CITED", contentMd, citations: [], note: "", agent: "", sources: [], sourceNote: "", hash: "", generatedIn: "" });
const iteration = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  output: "# CSR\n\n## Introduction\n\nThe introduction.",
  rules: "",
  guardrails: "",
  criteria: "",
  model: "",
  generated_by: "",
  test_inputs: "",
  input_files: [],
  created_at: "",
  engine: "agents",
  units: [unit("introduction", "Introduction", "The introduction."), unit("safety", "Safety", "No serious events.")],
  ...extra,
});
const comment = (id: string, author: { email: string; name: string }, body: string, extra: Record<string, unknown> = {}) => ({
  id,
  author_email: author.email,
  author_name: author.name,
  body,
  status: "open",
  parent_id: "",
  iteration_id: "it-owner",
  page: 1,
  section: "Safety",
  section_id: "safety",
  created_at: "Today 10:00",
  ...extra,
});

const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };

async function seed(extra: Record<string, unknown> = {}) {
  await deps.skills.append(
    SkillRecord.parse({
      id: "s1",
      name: "CSR Writer",
      owner: roster.maya.email,
      status: "mvp-review",
      testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
      files: [TEMPLATE],
      sections: [{ name: "Introduction", content: "Introduce." }, { name: "Safety", content: "List events." }],
      iterations: [iteration("it-owner"), iteration("it-sarah", { generated_by: roster.sarah.name, generated_by_email: roster.sarah.email })],
      ...extra,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
}

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI() });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.objects.writeBytes(documentFilePath("s1", TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
});
afterEach(() => setDeps(undefined));

const get = (cookie: string, iterationId: string) =>
  exportDocument(request(`/api/skills/s1/iterations/${iterationId}/export?format=docx`, "GET", cookie), withParams({ skillId: "s1", iterationId }));

async function partsOf(response: Response) {
  expect(response.status).toBe(200);
  const parts = unzipBounded(new Uint8Array(await response.arrayBuffer()))!;
  const text = (name: string) => (parts[name] ? new TextDecoder().decode(parts[name]) : "");
  return { document: text("word/document.xml"), comments: text("word/comments.xml") };
}

describe("a test document's export and the template's guidance", () => {
  it("shows the guidance as comments beside the content by default, out of the text", async () => {
    await seed();
    const { document, comments } = await partsOf(await get(roster.cookie(roster.maya), "it-owner"));
    expect(document).not.toContain("Describe the background of the study");
    expect(comments).toContain("Describe the background of the study and its rationale.");
    expect(comments).toContain('w:author="Template guidance"');
  });

  it("follows the owner's setting: removed, or kept in the text", async () => {
    await seed({ instruction_text: "remove" });
    const removed = await partsOf(await get(roster.cookie(roster.maya), "it-owner"));
    expect(removed.document).not.toContain("Describe the background of the study");
    expect(removed.comments).toBe("");
    await seed({ instruction_text: "keep" });
    expect((await partsOf(await get(roster.cookie(roster.maya), "it-owner"))).document).toContain("Describe the background of the study");
  });
});

describe("the readers' comments in a test document's export", () => {
  it("carries the owner's view of the document's comments, with replies, beside their section", async () => {
    await seed({
      instruction_text: "remove",
      comments: [
        comment("c1", roster.sarah, "Name the MedDRA version."),
        comment("c2", roster.maya, "Will do.", { parent_id: "c1", page: 0, section: "", section_id: undefined }),
        comment("c3", roster.sarah, "On another document.", { iteration_id: "it-sarah" }),
      ],
    });
    const { document, comments } = await partsOf(await get(roster.cookie(roster.maya), "it-owner"));
    expect(comments).toContain("Name the MedDRA version.");
    expect(comments).toContain("Will do.");
    expect(comments).not.toContain("On another document.");
    const id = /<w:comment [^>]*w:id="(\d+)" w:author="Sarah Chen"/.exec(comments)![1];
    const at = document.indexOf(`<w:commentRangeStart w:id="${id}"/>`);
    expect(at).toBeGreaterThan(document.indexOf("Safety"));
    expect(at).toBeLessThan(document.indexOf("No serious events."));
  });

  it("carries to a tester only the comments their detail view shows them", async () => {
    const sarahTemplate = { id: "t9", name: "Sarah Template.docx", kind: "test-template", stage: "testing", uploaded_by: roster.sarah.email };
    // Stored in the tester's own folder, as an upload is now kept.
    await deps.objects.writeBytes(skillFilePath("s1", sarahTemplate), templateDocx(CSR_BODY), "application/octet-stream");
    await seed({
      instruction_text: "remove",
      files: [TEMPLATE, sarahTemplate],
      comments: [
        comment("c1", roster.sarah, "My own note.", { iteration_id: "it-sarah" }),
        comment("c2", roster.maya, "The owner's own note.", { iteration_id: "it-sarah" }),
        comment("c3", roster.jordan, "A note on the owner's document.", { iteration_id: "it-owner" }),
      ],
    });
    const response = await get(roster.cookie(roster.sarah), "it-sarah");
    expect(JSON.parse(decodeURIComponent(response.headers.get(SKILL_EXPORT_REPORT_HEADER)!))).toMatchObject({ template_file_id: "t9" });
    const { comments } = await partsOf(response);
    // The tester's own document: every comment on it is shown to them (skills/access.ts), none from another.
    expect(comments).toContain("My own note.");
    expect(comments).toContain("The owner&apos;s own note.");
    expect(comments).not.toContain("A note on the owner");
  });
});

describe("which template a test document's export uses", () => {
  it("is the one the run followed when there are several, else the most recent", async () => {
    const other = { ...TEMPLATE, id: "t2", name: "Other.docx" };
    await deps.objects.writeBytes(documentFilePath("s1", other.name), templateDocx([heading(1, "Introduction"), p("BodyText", "[Insert]")]), "application/octet-stream");
    await seed({ files: [TEMPLATE, other], iterations: [iteration("it-owner", { template: TEMPLATE.name }), iteration("it-latest")] });
    const followed = await get(roster.cookie(roster.maya), "it-owner");
    expect(JSON.parse(decodeURIComponent(followed.headers.get(SKILL_EXPORT_REPORT_HEADER)!))).toMatchObject({ template_file_id: "t1", templates: 2 });
    const latest = await get(roster.cookie(roster.maya), "it-latest");
    expect(JSON.parse(decodeURIComponent(latest.headers.get(SKILL_EXPORT_REPORT_HEADER)!))).toMatchObject({ template_file_id: "t2" });
  });

  it("places a section by the anchor confirmed for that template", async () => {
    await seed({
      instruction_text: "remove",
      sections: [{ name: "Background", content: "Introduce.", metadata: { template_anchor: { file_id: "t1", index: 0, heading: "1. Introduction", key: "introduction" } } }],
      iterations: [iteration("it-owner", { units: [unit("background", "Background", "Why XY-0001 was run.")] })],
    });
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(JSON.parse(decodeURIComponent(response.headers.get(SKILL_EXPORT_REPORT_HEADER)!))).toMatchObject({ matched: 1, unmatched_sections: [] });
    expect((await partsOf(response)).document).not.toContain("Sections not in the template");
  });
});

describe("a test document's export with a template whose comments part cannot be read", () => {
  it("is exported without comments, and the report says why, where it never failed before", async () => {
    const broken = templateParts(CSR_BODY);
    const rels = new TextDecoder().decode(broken["word/_rels/document.xml.rels"]).replace("</Relationships>", '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>');
    const bytes = zipSync({ ...broken, "word/comments.xml": strToU8("<w:comments><w:comment>"), "word/_rels/document.xml.rels": strToU8(rels) });
    await deps.objects.writeBytes(documentFilePath("s1", TEMPLATE.name), bytes, "application/octet-stream");
    await seed({ comments: [comment("c1", roster.sarah, "Name the MedDRA version.")] });
    const response = await get(roster.cookie(roster.maya), "it-owner");
    expect(response.status).toBe(200);
    expect(JSON.parse(decodeURIComponent(response.headers.get(SKILL_EXPORT_REPORT_HEADER)!))).toMatchObject({ comments_skipped: "comments_part_unreadable" });
    const { document } = await partsOf(response);
    expect(document).not.toMatch(/commentRangeStart|commentReference/);
    expect(document).not.toContain("Describe the background of the study");
  });
});
