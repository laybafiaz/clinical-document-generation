// A section's sources (GET /api/skills/{skillId}/sections/{sectionId}/sources), the skill's output example read as
// sections (GET /api/skills/{skillId}/example), and the owner's edit of both through the skill's PATCH. Both reads are the
// owner's: a tester, a reviewer and anyone else are refused, and a tester's own view of the skill gains nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillExample, SkillRecord, SkillSectionSources } from "@/shared/api/skills";
import { GET as readSkill, PATCH as patchSkill } from "../../src/app/api/skills/[skillId]/route";
import { GET as readSources } from "../../src/app/api/skills/[skillId]/sections/[sectionId]/sources/route";
import { GET as readExample } from "../../src/app/api/skills/[skillId]/example/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

// Synthetic: an invented skill for study QZ-4471.
const SECTIONS = [
  { name: "Study summary", content: "**Expectation:** Summarise the study.\n**Sources:** Clinical study report, Protocol" },
  { name: "Safety", content: "**Expectation:** Summarise safety.\n**Sources:** Investigator brochure", metadata: { human_review_trigger: "Any death", sub_note: "kept" } },
  { name: "Study title", content: "**Expectation:** The study title.", metadata: { kind: "input", input_key: "study_title" } },
];

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI() });
  roster = await seedRoster(deps);
  setDeps(deps);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  setDeps(undefined);
});

async function seed(files: { name: string; kind: string; text?: string }[], fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({
    id: "s1", name: "Study brief", owner: roster.maya.email, status: "mvp-review", instructions: "Write a brief.",
    testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
    sections: SECTIONS,
    files: files.map((file, index) => ({ id: `f${index}`, name: file.name, kind: file.kind, stage: "creation", uploaded_by: roster.maya.email })),
    ...fields,
  });
  for (const file of files) await deps.objects.writeBytes(documentFilePath("s1", file.name), Buffer.from(file.text ?? `text of ${file.name}`), "text/markdown");
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
}

const sources = (cookie: string, sectionId: string, occurrence?: number) =>
  readSources(request(`/api/skills/s1/sections/${sectionId}/sources${occurrence === undefined ? "" : `?occurrence=${occurrence}`}`, "GET", cookie), withParams({ skillId: "s1", sectionId }));
const example = (cookie: string) => readExample(request("/api/skills/s1/example", "GET", cookie), withParams({ skillId: "s1" }));
const patch = (cookie: string, body: unknown) => patchSkill(request("/api/skills/s1", "PATCH", cookie, body), withParams({ skillId: "s1" }));
const detail = async (cookie: string) => (await readSkill(request("/api/skills/s1", "GET", cookie), withParams({ skillId: "s1" }))).json();

const FILES = [
  { name: "QZ-4471 Clinical Study Report.md", kind: "reference" },
  { name: "Safety notes.md", kind: "reference" },
  { name: "Layout.md", kind: "template" },
];

describe("GET /api/skills/{skillId}/sections/{sectionId}/sources", () => {
  it("gives the owner the declared sources and which input uploads each matches, through the run's matcher", async () => {
    await seed(FILES);
    const response = await sources(roster.cookie(roster.maya), "study-summary");
    expect(response.status).toBe(200);
    const body = SkillSectionSources.parse(await response.json());
    expect(body).toMatchObject({ section_id: "study-summary", heading: "Study summary", kind: "evidence", reads_sources: true });
    expect(body.declared).toEqual(["Clinical study report", "Protocol"]);
    // Only input documents are listed: the template is not a source of a test run.
    expect(body.uploads.map((upload) => upload.name)).toEqual(["QZ-4471 Clinical Study Report.md", "Safety notes.md"]);
    expect(body.uploads[0].declared).toEqual(["Clinical study report"]);
    expect(body.uploads[1].declared).toEqual([]);
    expect(body.unmatched_declared).toEqual(["Protocol"]);
    expect(body.fallback).toBeNull();
    expect(body.note).toBe("No source chosen for this document matches the section's declared sources: Protocol.");
  });

  it("matches an Excel workbook upload like any other input document", async () => {
    await seed([...FILES, { name: "QZ-4471 Protocol.xlsx", kind: "reference" }]);
    const body = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "study-summary")).json());
    expect(body.uploads.map((upload) => upload.name)).toEqual(["QZ-4471 Clinical Study Report.md", "Safety notes.md", "QZ-4471 Protocol.xlsx"]);
    expect(body.uploads[2]).toMatchObject({ name: "QZ-4471 Protocol.xlsx", declared: ["Protocol"] });
    expect(body.unmatched_declared).toEqual([]);
    expect(body.note).toBe("");
  });

  it("says what a run does when no declared name matches any upload", async () => {
    await seed(FILES);
    const body = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety")).json());
    expect(body.declared).toEqual(["Investigator brochure"]);
    expect(body.unmatched_declared).toEqual(["Investigator brochure"]);
    expect(body.fallback).toBe("all");
    expect(body.note).toContain("so it draws on all of them");
  });

  it("reports a section of a kind that reads no sources, with nothing to edit", async () => {
    await seed(FILES);
    const body = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "study-title")).json());
    expect(body).toMatchObject({ kind: "input", reads_sources: false, declared: [], source_mapping: [], unmatched_declared: [] });
  });

  it("answers 404 for a section the skill does not have", async () => {
    await seed(FILES);
    const response = await sources(roster.cookie(roster.maya), "no-such-section");
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("section_not_found");
  });

  it("is refused to a tester, a reviewer and anyone else, with the owner's refusal", async () => {
    await seed(FILES);
    for (const account of [roster.sarah, roster.jordan, roster.sam]) {
      const response = await sources(roster.cookie(account), "study-summary");
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe("not_owner");
    }
  });
});

describe("the owner's edit of a section's sources, through PATCH /api/skills/{skillId}", () => {
  it("round-trips Sources and source_mapping, keeps the section's other metadata and the other sections as they were", async () => {
    await seed(FILES);
    const before = await detail(roster.cookie(roster.maya));
    const sections = before.sections.map((section: Record<string, unknown>) =>
      section.name === "Safety"
        ? { ...section, content: "**Expectation:** Summarise safety.\n**Sources:** Safety notes", metadata: { human_review_trigger: "Any death", sub_note: "kept", source_mapping: [{ source: "Adverse events" }] } }
        : section,
    );
    const saved = await patch(roster.cookie(roster.maya), { sections });
    expect(saved.status).toBe(200);

    const body = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety")).json());
    expect(body.declared).toEqual(["Safety notes"]);
    expect(body.source_mapping).toEqual(["Adverse events"]);
    expect(body.uploads.find((upload) => upload.name === "Safety notes.md")?.declared).toEqual(["Safety notes"]);
    expect(body.fallback).toBeNull();

    const after = await detail(roster.cookie(roster.maya));
    const safety = after.sections.find((section: { name: string }) => section.name === "Safety");
    expect(safety.metadata).toEqual({ human_review_trigger: "Any death", sub_note: "kept", source_mapping: [{ source: "Adverse events" }] });
    expect(after.sections.find((section: { name: string }) => section.name === "Study summary")).toEqual(before.sections[0]);
    expect(after.sections.find((section: { name: string }) => section.name === "Study title").metadata).toEqual({ kind: "input", input_key: "study_title" });
  });

  it("refuses a tester's PATCH, so the editor cannot be reached around the owner check", async () => {
    await seed(FILES);
    const response = await patch(roster.cookie(roster.sarah), { sections: SECTIONS });
    expect(response.status).toBe(403);
  });
});

describe("two sections whose names give one anchor", () => {
  const TWINS = [
    { name: "Safety", content: "**Expectation:** One.\n**Sources:** Safety report", metadata: { source_mapping: [{ source: "Adverse events" }] } },
    { name: "Safety!", content: "**Expectation:** Two.\n**Sources:** Investigator brochure", metadata: { source_mapping: [{ source: "Brochure appendix" }] } },
  ];

  it("refuses an ambiguous id, and answers for each section by its occurrence with its own lists", async () => {
    await seed(FILES, { sections: TWINS });
    const refused = await sources(roster.cookie(roster.maya), "safety");
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe("ambiguous_section");
    const first = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety", 0)).json());
    const second = SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety", 1)).json());
    expect([first.heading, first.declared, first.source_mapping]).toEqual(["Safety", ["Safety report"], ["Adverse events"]]);
    expect([second.heading, second.declared, second.source_mapping]).toEqual(["Safety!", ["Investigator brochure"], ["Brochure appendix"]]);
    expect((await sources(roster.cookie(roster.maya), "safety", 2)).status).toBe(404);
  });

  it("saves the second section's sources without touching the first", async () => {
    await seed(FILES, { sections: TWINS });
    const before = await detail(roster.cookie(roster.maya));
    const sections = before.sections.map((section: Record<string, unknown>) => (section.name === "Safety!" ? { ...section, content: "**Expectation:** Two.\n**Sources:** Safety notes" } : section));
    expect((await patch(roster.cookie(roster.maya), { sections })).status).toBe(200);
    const after = await detail(roster.cookie(roster.maya));
    expect(after.sections[0]).toEqual(before.sections[0]);
    expect(SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety", 1)).json()).declared).toEqual(["Safety notes"]);
    expect(SkillSectionSources.parse(await (await sources(roster.cookie(roster.maya), "safety", 0)).json()).declared).toEqual(["Safety report"]);
  });

  it("keeps a unique id answering as before, with or without an occurrence", async () => {
    await seed(FILES);
    expect((await sources(roster.cookie(roster.maya), "study-summary")).status).toBe(200);
    expect((await sources(roster.cookie(roster.maya), "study-summary", 0)).status).toBe(200);
  });
});

describe("GET /api/skills/{skillId}/example", () => {
  it("reads a Markdown output example as sections", async () => {
    await seed([{ name: "Finished brief.md", kind: "training", text: "# Study summary\n\nThe QZ-4471 study enrolled 40 adults.\n\nA second paragraph.\n\n## 2. Safety\n\nNo deaths were reported.\n" }]);
    const body = SkillExample.parse(await (await example(roster.cookie(roster.maya))).json());
    expect(body.file).toEqual({ id: "f0", name: "Finished brief.md" });
    expect(body.note).toBe("");
    expect(body.sections).toEqual([
      { heading: "Study summary", text: "The QZ-4471 study enrolled 40 adults.\n\nA second paragraph." },
      { heading: "2. Safety", text: "No deaths were reported." },
    ]);
  });

  it("says so when the skill has no output example, or it cannot be read as sections", async () => {
    await seed(FILES);
    const none = SkillExample.parse(await (await example(roster.cookie(roster.maya))).json());
    expect(none).toMatchObject({ file: null, sections: [] });
    expect(none.note).toContain("no output example");

    await deps.skills.append(
      SkillRecord.parse({ ...(await deps.skills.get("s1")), files: [{ id: "p1", name: "Finished brief.pdf", kind: "training", stage: "creation", uploaded_by: roster.maya.email }] }),
      [], { writeKind: "manual_save", createdBy: "" },
    );
    await deps.objects.writeBytes(documentFilePath("s1", "Finished brief.pdf"), Buffer.from("%PDF-1.4"), "application/pdf");
    const unreadable = SkillExample.parse(await (await example(roster.cookie(roster.maya))).json());
    expect(unreadable.file?.name).toBe("Finished brief.pdf");
    expect(unreadable.sections).toEqual([]);
    expect(unreadable.note).toContain("could not be read as sections");
  });

  it("is refused to a tester, a reviewer and anyone else", async () => {
    await seed([{ name: "Finished brief.md", kind: "training", text: "# Study summary\n\nCREATOR EXAMPLE TEXT" }]);
    for (const account of [roster.sarah, roster.jordan, roster.sam]) {
      const response = await example(roster.cookie(account));
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain("CREATOR EXAMPLE TEXT");
    }
  });
});

describe("what a tester's view of the skill gains", () => {
  it("nothing: no source mapping or example text beyond what the skill's sections already carried", async () => {
    await seed([{ name: "Finished brief.md", kind: "training", text: "# Study summary\n\nCREATOR EXAMPLE TEXT" }, ...FILES]);
    const view = await detail(roster.cookie(roster.sarah));
    expect(JSON.stringify(view)).not.toContain("CREATOR EXAMPLE TEXT");
    expect(view.files).toEqual([]);
    expect(Object.keys(view).sort()).not.toContain("section_sources");
    expect(Object.keys(view).sort()).not.toContain("example");
  });
});

describe("the occurrence parameter", () => {
  it("refuses a value that is present and not one whole number, naming the parameter", async () => {
    await seed(FILES);
    for (const bad of ["-1", "1.5", "abc", "", "1e2", " 1"]) {
      const response = await readSources(request(`/api/skills/s1/sections/study-summary/sources?occurrence=${encodeURIComponent(bad)}`, "GET", roster.cookie(roster.maya)), withParams({ skillId: "s1", sectionId: "study-summary" }));
      expect(response.status, JSON.stringify(bad)).toBe(400);
      const error = (await response.json()).error;
      expect(error.code).toBe("bad_request");
      expect(error.message).toContain("occurrence");
    }
    const repeated = await readSources(request("/api/skills/s1/sections/study-summary/sources?occurrence=0&occurrence=1", "GET", roster.cookie(roster.maya)), withParams({ skillId: "s1", sectionId: "study-summary" }));
    expect(repeated.status).toBe(400);
  });

  it("answers 404 for a whole number past the last match, however large", async () => {
    await seed(FILES);
    for (const far of [1, 99999, "99999999999999999999999"]) expect((await sources(roster.cookie(roster.maya), "study-summary", far as number)).status).toBe(404);
  });
});

describe("a write made from a stale read of the skill", () => {
  const rowVersionOf = async () => (await detail(roster.cookie(roster.maya))).row_version as number;
  const withSources = (sections: Record<string, unknown>[], name: string, content: string) => sections.map((section) => (section.name === name ? { ...section, content } : section));

  it("is given to the owner on their own read, and to nobody else", async () => {
    await seed(FILES);
    expect(typeof (await detail(roster.cookie(roster.maya))).row_version).toBe("number");
    expect((await detail(roster.cookie(roster.sarah))).row_version).toBeUndefined();
    expect((await detail(roster.cookie(roster.jordan))).row_version).toBeUndefined();
  });

  it("is refused with 409 stale_skill when another write landed after the read, and nothing is lost", async () => {
    await seed(FILES);
    const read = await detail(roster.cookie(roster.maya));
    // Someone else's write lands between this read and the PATCH.
    const other = await patch(roster.cookie(roster.maya), { sections: withSources(read.sections, "Study summary", "**Expectation:** Summarise the study.\n**Sources:** Protocol only") });
    expect(other.status).toBe(200);
    const mine = await patch(roster.cookie(roster.maya), { expected_row_version: read.row_version, sections: withSources(read.sections, "Safety", "**Expectation:** Summarise safety.\n**Sources:** Safety notes") });
    expect(mine.status).toBe(409);
    expect((await mine.json()).error.code).toBe("stale_skill");
    const after = await detail(roster.cookie(roster.maya));
    expect(after.sections.find((section: { name: string }) => section.name === "Study summary").content).toContain("Protocol only");
    expect(after.sections.find((section: { name: string }) => section.name === "Safety").content).toContain("Investigator brochure");
    expect(after.row_version).toBe(read.row_version + 1);
  });

  it("is written when the version is the current one, and as before when none is sent", async () => {
    await seed(FILES);
    const read = await detail(roster.cookie(roster.maya));
    const first = await patch(roster.cookie(roster.maya), { expected_row_version: read.row_version, sections: withSources(read.sections, "Safety", "**Expectation:** Summarise safety.\n**Sources:** Safety notes") });
    expect(first.status).toBe(200);
    const again = await patch(roster.cookie(roster.maya), { sections: withSources(read.sections, "Safety", "**Expectation:** Summarise safety.\n**Sources:** Protocol") });
    expect(again.status).toBe(200);
    expect(await rowVersionOf()).toBeGreaterThan(read.row_version + 1);
  });

  it("is checked before the owner's other rules change anything: a stale edit by a non-owner is still not_owner", async () => {
    await seed(FILES);
    const response = await patch(roster.cookie(roster.sarah), { expected_row_version: 999, sections: SECTIONS });
    expect(response.status).toBe(403);
  });
});

describe("a heading with a character reference past U+10FFFF", () => {
  it("does not make the output example unreadable", async () => {
    await seed([{ name: "Finished brief.md", kind: "training", text: "# Tables &#99999999; and figures\n\nBody text.\n\n# Second &#x110000; heading\n\nMore." }]);
    const response = await example(roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    expect(SkillExample.parse(await response.json()).sections.map((section) => section.heading)).toEqual(["Tables &#99999999; and figures", "Second &#x110000; heading"]);
  });
});
