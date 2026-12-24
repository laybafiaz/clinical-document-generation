import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { buildGenerationRequest, checkPublished, sampleCaller, type CatalogSource } from "@/server/agents/request";
import { MAX_INLINE_SOURCES, MAX_INLINE_TEXT_CHARS, LIMITS } from "@/server/agents/contract";
import { MemoryObjectStore } from "@/server/data/gcs";
import { HttpError } from "@/server/errors";
import {
  SampleSourceError,
  plainText,
  sampleAgentsUrl,
  sampleChanges,
  inputHandling,
  sampleExclusions,
  sampleInlineSources,
  sampleInputFiles,
  sampleUnits,
  inputRecord,
} from "@/server/skills/sample";
import { documentFilePath } from "@/server/skills/workspace";
import type { User } from "@/server/users/store";
import { SkillRecord, type SkillFile, type SkillIteration } from "@/shared/api/skills";
import {
  EXTRACT_ON_UPLOADS,
  PAGE_BREAK,
  changedRows,
  currentAnswers,
  regenerateOptions,
  testRunSignature,
  TEST_CASE_MAX,
  fallbackNotice,
  inputNotice,
  mergeAnswers,
  withoutSampleContent,
  withVisibleSources,
  mappingRows,
  readSampleUnits,
  renderSampleDocument,
  sourceLabel,
  unmatchedDeclared,
  uploadSourceId,
  type SampleUnit,
} from "@/lib/sampleRun";

// A synthetic draft skill for the invented product XY-1234, with an input section, a condition on it, and an
// evidence section that declares a catalog source type (which no upload carries).
const OWNER = "maya.patel@example.com";
const TESTER = "sarah.chen@example.com";
const SECRET_TEXT = "SYNTHETIC-SECRET XY-1234 is dosed at 5 mg once daily.";

const file = (name: string, kind: string, extra: Partial<SkillFile> = {}): SkillFile =>
  ({ id: `f-${name}`, name, kind, stage: "creation", content_type: name.split(".").pop() ?? "", size: 1, uploaded_by: OWNER, ...extra }) as SkillFile;

const skill = (overrides: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "skill-xy-1234",
    name: "XY-1234 Brief",
    owner: OWNER,
    status: "draft",
    version: "01",
    document_type: "Dose Brief",
    instructions: "Cite every claim.",
    sections: [
      { name: "Strength", content: "**Expectation:** The XY-1234 strength.", metadata: { kind: "input", input_key: "strength" } },
      { name: "Background", content: "**Expectation:** Summarise XY-1234.\n**Sources:** Protocol" },
      {
        name: "Bridging",
        content: "**Expectation:** Bridge the strengths.",
        metadata: { applies_when: { field: "strength", one_of: ["10 mg"] } },
      },
    ],
    files: [file("protocol.md", "reference"), file("template.docx", "template"), file("example.md", "training")],
    testers: [{ email: TESTER, name: "Sarah Chen" }],
    ...overrides,
  });

const user = (email: string, persona: User["persona"] = "skills-creator"): User => ({
  email,
  name: email.split("@")[0],
  persona,
  role: "",
  initials: "XX",
  status: "active",
  sub: "",
});

const noCatalog = async (): Promise<CatalogSource | null> => null;
const SECRET = "synthetic-session-secret-0123456789abcdef";

async function store(files: Record<string, Uint8Array | string>) {
  const objects = new MemoryObjectStore();
  for (const [name, data] of Object.entries(files)) {
    await objects.writeBytes(documentFilePath("skill-xy-1234", name), typeof data === "string" ? Buffer.from(data, "utf8") : data, "application/octet-stream");
  }
  return objects;
}

const docx = (text: string) => zipSync({ "word/document.xml": strToU8(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`) });

async function refusal(promise: Promise<unknown>): Promise<SampleSourceError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SampleSourceError);
    return error as SampleSourceError;
  }
  throw new Error("expected a refusal");
}

describe("the sample's input files", () => {
  it("are the input documents only: templates and examples are not evidence", () => {
    expect(sampleInputFiles(skill()).map((item) => item.name)).toEqual(["protocol.md"]);
  });

  it("for a tester are only their own input documents, never the creator's, as the model path does (DF-12)", () => {
    const own = file("tester-protocol.md", "test-input", { stage: "testing", uploaded_by: TESTER });
    const record = skill({ files: [file("protocol.md", "reference"), own] });
    expect(sampleInputFiles(record, TESTER).map((item) => item.name)).toEqual(["tester-protocol.md"]);
    expect(sampleInputFiles(record, "").map((item) => item.name)).toEqual(["protocol.md"]);
  });

  it("for a tester who uploaded only a test template are none, so the creator's documents never fill in", () => {
    const template = file("tester-template.docx", "test-template", { stage: "testing", uploaded_by: TESTER });
    const record = skill({ files: [file("protocol.md", "reference"), template] });
    expect(sampleInputFiles(record, TESTER)).toEqual([]);
  });
});

describe("each input document on its own", () => {
  it("is text, read by /extract, a figure, or left out", () => {
    expect(["a.md", "b.TXT", "c.csv", "d.pptx"].map(inputHandling)).toEqual(["text", "text", "text", "text"]);
    expect(["report.PDF", "cmc.docx", "sheet.xlsx", "Results.XLSX"].map(inputHandling)).toEqual(["extract", "extract", "extract", "extract"]);
    expect(["logo.jpeg", "scan.jpg", "chart.png", "x.webp"].map(inputHandling)).toEqual(["figure", "figure", "figure", "figure"]);
    expect(["clip.mp4", "talk.mov", "old.doc", "macro.xlsm", "legacy.xls", "anim.gif"].map(inputHandling)).toEqual(["excluded", "excluded", "excluded", "excluded", "excluded", "excluded"]);
  });

  it("names before the run only the input documents it leaves out, never a template", () => {
    const mixed = skill({ files: [file("protocol.md", "reference"), file("report.PDF", "reference"), file("logo.jpeg", "reference"), file("clip.mp4", "reference"), file("t.mp4", "template")] });
    expect(sampleExclusions(mixed)).toEqual({ excluded: ["clip.mp4"], tooLarge: [] });
    expect(sampleExclusions(skill())).toEqual({ excluded: [], tooLarge: [] });
    const big = skill({ files: [file("huge.pdf", "reference", { size: 20 * 1024 * 1024 + 1 }), file("ok.pdf", "reference", { size: 20 * 1024 * 1024 })] });
    expect(sampleExclusions(big)).toEqual({ excluded: [], tooLarge: ["huge.pdf"] });
  });

  it("no longer names a workbook as left out, and names one over the 20 MiB /extract takes", () => {
    const books = skill({ files: [file("results.xlsx", "reference"), file("macro.xlsm", "reference"), file("huge.xlsx", "reference", { size: 20 * 1024 * 1024 + 1 })] });
    expect(sampleExclusions(books)).toEqual({ excluded: ["macro.xlsm"], tooLarge: ["huge.xlsx"] });
  });
});

describe("the note on a run's inputs", () => {
  it("names the files left out and the PDFs without a text layer, in the panel's words", () => {
    expect(inputNotice({ excluded: ["clip.mp4"], noTextLayer: ["scan.pdf"] })).toBe(
      "This run uses the document agents. Left out: clip.mp4 (video or unsupported). scan.pdf has no text layer; its pages are included as images.",
    );
  });

  it("names files cut, unread or over the run's limits", () => {
    expect(inputNotice({ cut: ["big.pdf"], unread: ["locked.pdf"], overLimit: ["f21.pdf"] })).toBe(
      "This run uses the document agents. Left out: locked.pdf (the document agents could not read it). Only the beginning of big.pdf is used; it is longer than one run takes. Left out: f21.pdf (the run already carries as many documents, or as much text, as it can).",
    );
  });

  it("says how many of a scanned PDF's pages are included when not all are", () => {
    expect(inputNotice({ noTextLayer: ["a.pdf", "b.pdf"], pagesCapped: ["b.pdf"], pagesShown: ["12"] })).toBe(
      "This run uses the document agents. a.pdf has no text layer; its pages are included as images. b.pdf has no text layer; only the first 12 pages are included as images.",
    );
  });

  it("names a workbook left out for its size in sheets, rows, columns or cells, and never as unsupported", () => {
    expect(inputNotice({ workbookTooLarge: ["results.xlsx"], excluded: ["macro.xlsm"] })).toBe(
      "This run uses the document agents. Left out: macro.xlsm (video or unsupported). Left out: results.xlsx (more than 20 sheets, 5,000 rows or 200 columns a sheet, or 2,000,000 cells).",
    );
    expect(inputNotice({ excluded: [], workbookTooLarge: [] })).toBe("");
  });

  it("is empty when there is nothing to say", () => {
    expect(inputNotice({ excluded: [], noTextLayer: [] })).toBe("");
    expect(inputNotice(undefined)).toBe("");
  });
});

describe("inline sources", () => {
  it("carry each file's text under upload:<skillId>:<fileName>, its title the file's name", async () => {
    const objects = await store({ "protocol.md": SECRET_TEXT, "cmc.docx": docx("XY-1234 tablets are white.") });
    const sources = await sampleInlineSources(objects, { id: "skill-xy-1234" }, [file("protocol.md", "reference"), file("cmc.docx", "reference")]);
    expect(sources).toEqual([
      { id: "upload:skill-xy-1234:protocol.md", title: "protocol.md", text: SECRET_TEXT },
      { id: "upload:skill-xy-1234:cmc.docx", title: "cmc.docx", text: "XY-1234 tablets are white." },
    ]);
  });

  it("make text plain as the contract reads it: line breaks to LF, other control characters to a space, nothing cut", () => {
    expect(plainText("a\r\nb\rc\u0007d\u2028e\tf\n")).toBe("a\nb\nc d e\tf");
  });

  it("refuse a file with no readable text by name, never its content", async () => {
    const objects = await store({ "protocol.pdf": "%PDF-1.7 synthetic" });
    const error = await refusal(sampleInlineSources(objects, { id: "skill-xy-1234" }, [file("protocol.pdf", "reference")]));
    expect(error).toMatchObject({ status: 422, code: "test_source_unreadable", file: "protocol.pdf" });
    expect(error.message).toContain("protocol.pdf");
  });

  it("refuse a file missing from storage by name", async () => {
    const error = await refusal(sampleInlineSources(new MemoryObjectStore(), { id: "skill-xy-1234" }, [file("gone.md", "reference")]));
    expect(error).toMatchObject({ code: "test_source_missing", file: "gone.md" });
  });

  it("refuse a file whose text is over the contract's limit, rather than cut it", async () => {
    const big = "x".repeat(LIMITS.inlineText + 1);
    const objects = await store({ "big.md": big });
    const error = await refusal(sampleInlineSources(objects, { id: "skill-xy-1234" }, [file("big.md", "reference")]));
    expect(error).toMatchObject({ code: "test_source_too_large", file: "big.md", details: { file: "big.md", chars: LIMITS.inlineText + 1, max: LIMITS.inlineText } });
    expect(JSON.stringify(error.details)).not.toContain("xxxx");
  });

  it("refuse more files than one request carries", async () => {
    const files = Array.from({ length: MAX_INLINE_SOURCES + 1 }, (_, i) => file(`f${i}.md`, "reference"));
    const error = await refusal(sampleInlineSources(new MemoryObjectStore(), { id: "skill-xy-1234" }, files));
    expect(error).toMatchObject({ code: "too_many_test_sources", details: { count: MAX_INLINE_SOURCES + 1, max: MAX_INLINE_SOURCES } });
  });

  it("refuse more text in total than one request carries, naming the file that passes it", async () => {
    const names = Array.from({ length: 8 }, (_, i) => `part${i}.md`);
    const objects = await store(Object.fromEntries(names.map((name) => [name, "y".repeat(LIMITS.inlineText)])));
    expect(8 * LIMITS.inlineText).toBeGreaterThan(MAX_INLINE_TEXT_CHARS);
    const error = await refusal(sampleInlineSources(objects, { id: "skill-xy-1234" }, names.map((name) => file(name, "reference"))));
    expect(error).toMatchObject({ code: "test_sources_too_large", file: "part7.md" });
  });

  it("refuse two files of one name, and a name the contract's id refuses", async () => {
    const objects = await store({ "a.md": "text" });
    expect(await refusal(sampleInlineSources(objects, { id: "skill-xy-1234" }, [file("a.md", "reference"), file("a.md", "test-input")]))).toMatchObject({
      code: "test_source_duplicate",
    });
    expect(await refusal(sampleInlineSources(objects, { id: "skill-xy-1234" }, [file("a\nb.md", "reference")]))).toMatchObject({ code: "test_source_name_invalid" });
  });
});

describe("the sample request", () => {
  const inline = [{ id: "upload:skill-xy-1234:protocol.md", title: "protocol.md", text: SECRET_TEXT }];
  const build = (record: SkillRecord, principal: User, overrides: Record<string, unknown> = {}) =>
    buildGenerationRequest({
      skill: record,
      documentId: "sample:skill-xy-1234:it01",
      sourceDocIds: [],
      inputs: { strength: "10 mg" },
      principal,
      correlationId: "corr-sample-1",
      catalog: noCatalog,
      principalSecret: SECRET,
      sample: { inlineSources: inline },
      ...overrides,
    });

  it("is built from the DRAFT skill with its section plans, kinds and conditions, sample: true and the draft version", async () => {
    const { request, appName } = await build(skill(), user(OWNER));
    expect(appName).toBe("skill");
    expect(request).toMatchObject({ sample: true, skillVersion: "01", skillId: "skill-xy-1234", sourceIds: ["upload:skill-xy-1234:protocol.md"], inputs: { strength: "10 mg" } });
    expect(request.inlineSources).toEqual(inline);
    expect(request.sourceLabels).toEqual({});
    expect(request.sections.map((section) => [section.id, section.kind])).toEqual([
      ["strength", "input"],
      ["background", "evidence"],
      ["bridging", "evidence"],
    ]);
    expect(request.sections[2].appliesWhen).toEqual({ field: "strength", oneOf: ["10 mg"] });
  });

  it("gives a section whose declared sources match no upload every source of the run, with a note saying so", async () => {
    const two = [
      { id: "upload:skill-xy-1234:cmc.md", title: "cmc.md", text: SECRET_TEXT },
      { id: "upload:skill-xy-1234:notes.md", title: "notes.md", text: SECRET_TEXT },
    ];
    const { request } = await build(skill(), user(OWNER), { sample: { inlineSources: two } });
    const background = request.sections.find((section) => section.id === "background")!;
    expect(background.sources).toEqual(two.map((source) => source.id));
    expect(background.note).toBe('Declared sources "Protocol" matched none of this document\'s sources, so it draws on all of them.');
  });

  it("narrows a section to the uploads its declared sources name by file name, and sends no labels", async () => {
    const two = [
      { id: "upload:skill-xy-1234:XY-1234_Protocol_v2.md", title: "XY-1234_Protocol_v2.md", text: SECRET_TEXT },
      { id: "upload:skill-xy-1234:notes.md", title: "notes.md", text: SECRET_TEXT },
    ];
    const sources = [
      { doc_id: two[0].id, labels: ["xy 1234 protocol v2", "reference"] },
      { doc_id: two[1].id, labels: ["note", "reference"] },
    ];
    const { request } = await build(skill(), user(OWNER), { sample: { inlineSources: two, sources } });
    const background = request.sections.find((section) => section.id === "background")!;
    expect(background.sources).toEqual([two[0].id]);
    expect(background.note ?? "").toBe("");
    expect(request.sourceLabels).toEqual({});
  });

  it("says nothing about declared sources when the run has one uploaded file", async () => {
    const { request } = await build(skill(), user(OWNER), { sample: { inlineSources: inline, uploads: 1 } });
    const background = request.sections.find((section) => section.id === "background")!;
    expect(background.sources).toEqual(["upload:skill-xy-1234:protocol.md"]);
    expect(background.note ?? "").toBe("");
  });

  it("keeps the note for one text source beside another upload, counted by the run's files", async () => {
    const { request } = await build(skill(), user(OWNER), { sample: { inlineSources: inline, uploads: 2 } });
    expect(request.sections.find((section) => section.id === "background")!.note).toContain('Declared sources "Protocol" matched none');
  });

  it("lets the owner run a sample of a draft, and an assigned tester during SME review, and refuses anyone else", async () => {
    await expect(build(skill(), user(OWNER))).resolves.toBeDefined();
    for (const status of ["mvp-review", "mvp-complete"]) {
      await expect(build(skill({ status }), user(TESTER, "document-creator"))).resolves.toBeDefined();
    }
    await expect(build(skill(), user("jordan.lee@example.com", "business-admin"))).rejects.toMatchObject({ status: 403, code: "sample_not_allowed" });
    await expect(build(skill({ status: "published", version: "1.0" }), user("sam@example.com", "document-creator"))).rejects.toMatchObject({ code: "sample_not_allowed" });
  });

  it("refuses a tester assigned while the skill is still a draft, as runIteration's tester rule does", async () => {
    await expect(build(skill(), user(TESTER, "document-creator"))).rejects.toMatchObject({ status: 403, code: "sample_not_allowed" });
    expect(sampleCaller(skill(), { email: TESTER })).toBe(false);
    expect(sampleCaller(skill({ status: "mvp-review" }), { email: TESTER })).toBe(true);
    expect(sampleCaller(skill({ status: "published" }), { email: TESTER })).toBe(false);
    expect(sampleCaller(skill(), { email: OWNER })).toBe(true);
  });

  it("keeps the published rule for any request that is not a sample", async () => {
    expect(() => checkPublished(skill())).toThrow(HttpError);
    expect(() => checkPublished(skill(), { principal: { email: OWNER.toUpperCase() } })).not.toThrow();
    expect(sampleCaller(skill(), { email: "" })).toBe(false);
    await expect(build(skill(), user(OWNER, "document-creator"), { sample: undefined, sourceDocIds: ["XY-1234-protocol"] })).rejects.toMatchObject({
      status: 409,
      code: "skill_not_published",
    });
  });

  it("refuses Library sources on a sample", async () => {
    await expect(build(skill(), user(OWNER), { sourceDocIds: ["XY-1234-protocol"] })).rejects.toMatchObject({ code: "sample_takes_no_library_sources" });
  });

  it("names the request's own regenerated sections and their governing field", async () => {
    const { request } = await build(skill(), user(OWNER), { sectionIds: ["bridging"] });
    expect(request.sections.map((section) => section.id)).toEqual(["strength", "bridging"]);
  });
});

describe("the agents' configuration", () => {
  it("refuses an address the agents client would refuse, with the client's typed error", () => {
    for (const bad of ["http://agents.example.com", "https://agents.example.com/run", "https://user:pw@agents.example.com", "not a url", "ftp://127.0.0.1"]) {
      let caught: unknown;
      try {
        sampleAgentsUrl({ AGENTS_URL: bad });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(HttpError);
      expect(caught).toMatchObject({ status: 503, code: "agents_unavailable" });
    }
    expect(() => sampleAgentsUrl({ DOCGEN_AGENTS_URL: "http://agents.example.com" })).toThrow(HttpError);
  });

  it("reads AGENTS_URL or DOCGEN_AGENTS_URL, and is null when neither is set", () => {
    expect(sampleAgentsUrl({})).toBeNull();
    expect(sampleAgentsUrl({ AGENTS_URL: " http://127.0.0.1:8020/ " })).toBe("http://127.0.0.1:8020");
    expect(sampleAgentsUrl({ DOCGEN_AGENTS_URL: "https://agents.example.com" })).toBe("https://agents.example.com");
  });
});

const unit = (overrides: Partial<SampleUnit>): SampleUnit => ({
  sectionId: "background",
  heading: "Background",
  kind: "evidence",
  status: "FILLED_CITED",
  contentMd: "XY-1234 is a synthetic tablet.",
  citations: [{ sourceId: "upload:skill-xy-1234:protocol.md", locator: "protocol.md §2" }],
  note: "",
  agent: "evidence_writer",
  sources: ["upload:skill-xy-1234:protocol.md"],
  sourceNote: "",
  hash: "h1",
  generatedIn: "it01",
  ...overrides,
});

describe("units and their page view", () => {
  it("render one H2 per unit under the skill's title, never splitting a section across pages", () => {
    const long = Array.from({ length: 497 }, () => "word").join(" ");
    const output = renderSampleDocument("XY-1234 Brief", [
      unit({ sectionId: "a", heading: "A", contentMd: long }),
      unit({ sectionId: "b", heading: "B", contentMd: "## Inner\n\nShort." }),
      unit({ sectionId: "c", heading: "C", status: "NOT_APPLICABLE", contentMd: "" }),
      unit({ sectionId: "d", heading: "", status: "NOT_GENERATED", contentMd: "" }),
    ]);
    const pages = output.split(PAGE_BREAK).map((page) => page.trim());
    expect(pages[0]).toMatch(/^# XY-1234 Brief\n\n## A\n\n/);
    expect(pages[1]).toContain("## B\n\n### Inner");
    expect(output).toContain("## C\n\n_Not applicable under the skill's conditions._");
    expect(output).toContain("## d\n\n_Not generated in this run._");
    expect(output.match(/^## /gm)).toHaveLength(4);
  });

  it("read back tolerantly: a unit without a section id is dropped and an unknown status needs validation", () => {
    expect(readSampleUnits([{ sectionId: "a", status: "APPROVED", citations: [{ sourceId: "s", locator: "l" }, null] }, { status: "FILLED_CITED" }, "x"])).toEqual([
      expect.objectContaining({ sectionId: "a", status: "NEEDS_VALIDATION", citations: [{ sourceId: "s", locator: "l" }], kind: "evidence" }),
    ]);
    expect(readSampleUnits(undefined)).toEqual([]);
  });

  it("keep every section the run did not regenerate exactly as the base document had it", () => {
    const base = [unit({ sectionId: "strength", contentMd: "10 mg", generatedIn: "it01" }), unit({ sectionId: "background", generatedIn: "it01" })];
    const fresh = unit({ sectionId: "background", contentMd: "Rewritten.", generatedIn: "it02" });
    const result = {
      written: new Map([["background", fresh]]),
      plans: [{ id: "strength", heading: "Strength", kind: "input" as const, inputKey: "strength" }, { id: "background", heading: "Background" }, { id: "bridging", heading: "Bridging" }],
      requested: ["background"],
    };
    const units = sampleUnits(result, base, "it02");
    expect(units[0]).toBe(base[0]);
    expect(units[1]).toBe(fresh);
    expect(units[2]).toMatchObject({ sectionId: "bridging", status: "NOT_GENERATED", generatedIn: "it02" });
  });

  it("marks a requested section the run stopped before writing as not generated, never its old unit", () => {
    const base = [unit({ sectionId: "strength", generatedIn: "it01" }), unit({ sectionId: "background", contentMd: "Old text.", generatedIn: "it01" })];
    const stop = { code: "agents_timeout", message: "The document agents did not answer in time." };
    const result = {
      written: new Map<string, SampleUnit>(),
      plans: [{ id: "strength", heading: "Strength", kind: "input" as const, inputKey: "strength" }, { id: "background", heading: "Background" }],
      requested: ["background"],
      stop,
    };
    const units = sampleUnits(result, base, "it02");
    expect(units[0]).toBe(base[0]);
    expect(units[1]).toMatchObject({ sectionId: "background", status: "NOT_GENERATED", contentMd: "", generatedIn: "it02", note: stop.message });
  });
});

describe("the mapping view", () => {
  it("shows per section the files it drew on with their locators, the declared sources that matched nothing, and its status", () => {
    const rows = mappingRows(
      [
        unit({ sourceNote: 'Declared sources "Protocol", "IB" matched none of this document\'s sources, so it draws on all of them.' }),
        unit({ sectionId: "table", heading: "Composition", kind: "extract", status: "NEEDS_AUTHOR", citations: [], generatedIn: "it01" }),
      ],
      "it02",
      "skill-xy-1234",
    );
    expect(rows[0]).toMatchObject({
      sectionId: "background",
      statusLabel: "Filled, cited",
      citations: [{ source: "protocol.md", locator: "protocol.md §2", sourceId: "upload:skill-xy-1234:protocol.md" }],
      drewOn: ["protocol.md"],
      allowed: ["protocol.md"],
      unmatched: ["Protocol", "IB"],
      fallback: "all",
      kept: true,
      agent: "evidence_writer",
    });
    expect(rows[1]).toMatchObject({ status: "NEEDS_AUTHOR", hint: EXTRACT_ON_UPLOADS, drewOn: [] });
  });

  it("reads both forms of the web's source note", () => {
    expect(unmatchedDeclared("No source chosen for this document matches the section's declared sources: IB, CMC.")).toEqual({ unmatched: ["IB", "CMC"], fallback: null });
    expect(unmatchedDeclared('Declared sources "SAP" matched none of this document\'s sources, so it has no source.')).toEqual({ unmatched: ["SAP"], fallback: "none" });
    expect(unmatchedDeclared("")).toEqual({ unmatched: [], fallback: null });
  });

  it("names an upload by its file name", () => {
    expect(uploadSourceId("s1", "a:b.md")).toBe("upload:s1:a:b.md");
    expect(sourceLabel("upload:s1:a:b.md", "s1")).toBe("a:b.md");
    expect(sourceLabel("XY-1234-protocol")).toBe("XY-1234-protocol");
  });
});

describe("what changed since a test document", () => {
  const iterationOf = (record: SkillRecord, units: SampleUnit[]): SkillIteration =>
    ({ id: "it01", output: "x", rules: record.instructions, guardrails: "", criteria: "", model: "", units, answers: { strength: "10 mg" }, source_ids: ["upload:skill-xy-1234:protocol.md"] }) as unknown as SkillIteration;

  it("is the sections a skill edit changed, by the existing affected-sections diff", async () => {
    const before = skill();
    const { sampleSectionHashes } = await import("@/server/skills/sample");
    const hashes = sampleSectionHashes(before);
    const units = [...hashes].map(([id, hash]) => unit({ sectionId: id, hash }));
    const iteration = iterationOf(before, units);
    expect(sampleChanges(before, iteration)).toEqual({ sections: [], removed: [], skillWide: [] });
    const edited = skill({
      sections: [
        before.sections[0],
        { name: "Background", content: "**Expectation:** Summarise XY-1234 in two lines.\n**Sources:** Protocol" },
        before.sections[2],
      ],
    });
    expect(sampleChanges(edited, iteration).sections).toEqual(["background"]);
    expect(sampleChanges(before, iteration, { answers: { strength: "5 mg" } }).sections).toEqual(["strength", "bridging"]);
    expect(sampleChanges(skill({ instructions: "New rules." }), iteration)).toEqual({
      sections: ["strength", "background", "bridging"], removed: [], skillWide: ["The skill's rules or guardrails changed."],
    });
  });

  it("keeps to the edited sections when the rules were also reworded, as a builder chat turn does", async () => {
    const before = skill();
    const { sampleSectionHashes } = await import("@/server/skills/sample");
    const units = [...sampleSectionHashes(before)].map(([id, hash]) => unit({ sectionId: id, hash }));
    const iteration = iterationOf(before, units);
    const edited = skill({
      instructions: `${before.instructions} Reworded.`,
      sections: [
        before.sections[0],
        { name: "Background", content: "**Expectation:** Summarise XY-1234 in two lines.\n**Sources:** Protocol" },
        before.sections[2],
      ],
    });
    expect(sampleChanges(edited, iteration)).toEqual({ sections: ["background"], removed: [], skillWide: ["The skill's rules or guardrails changed."] });
    const newModel = { ...edited, model: "gemini-other" } as SkillRecord;
    expect(sampleChanges(newModel, iteration).sections).toEqual(["strength", "background", "bridging"]);
  });

  it("marks nothing changed after a chat turn that re-sends the rules, and only the edited section when the message was about it", async () => {
    const { applyTurn } = await import("@/server/skill-sessions/chat");
    const { sampleSectionHashes } = await import("@/server/skills/sample");
    const before = skill({ instructions: "Use only the protocol.", guardrails: "Never invent a number" });
    const units = [...sampleSectionHashes(before)].map(([id, hash]) => unit({ sectionId: id, hash }));
    const iteration = { ...iterationOf(before, units), guardrails: before.guardrails, model: "m" } as SkillIteration;
    const turn = { assistant_message: "ok", skill_markdown: "", name: "", department: "", description: "", skill_type: "", sections: [], verbatim_text: "", criteria: "", do_not_use: "", missing_fields: [], instructions: "Use only the protocol.", guardrails: "Never invent a number." };
    const resent = structuredClone(before);
    applyTurn(resent, turn, "m", () => undefined, "merge", "Make the Background section shorter");
    expect(sampleChanges(resent, iteration)).toEqual({ sections: [], removed: [], skillWide: [] });
    const rewritten = structuredClone(before);
    const section = { name: "Background", content: "**Expectation:** Summarise XY-1234 in two lines. **Sources:** Protocol" };
    applyTurn(rewritten, { ...turn, instructions: "Different rules.", sections: [section] }, "m", () => undefined, "merge", "Make the Background section shorter");
    expect(sampleChanges(rewritten, iteration)).toEqual({ sections: ["background"], removed: [], skillWide: [] });
  });

  it("keeps a section added since the document in the changed set, and lists a removed one apart, never to request", async () => {
    const before = skill();
    const { sampleSectionHashes } = await import("@/server/skills/sample");
    const units = [...sampleSectionHashes(before)].map(([id, hash]) => unit({ sectionId: id, hash }));
    const iteration = iterationOf(before, units);
    const reshaped = skill({
      sections: [before.sections[0], before.sections[1], { name: "Safety", content: "**Expectation:** Summarise XY-1234 safety." }],
    });
    expect(sampleChanges(reshaped, iteration)).toEqual({ sections: ["safety"], removed: ["bridging"], skillWide: [] });
  });

  it("reads a replaced input document as a change, though its name and so its upload id are the same", async () => {
    const before = skill();
    const { sampleSectionHashes } = await import("@/server/skills/sample");
    const units = [...sampleSectionHashes(before)].map(([id, hash]) => unit({ sectionId: id, hash }));
    const recorded = { ...iterationOf(before, units), input_record: inputRecord(before, [file("protocol.md", "reference")]) } as SkillIteration;
    expect(recorded.input_record).toEqual([{ id: "upload:skill-xy-1234:protocol.md", file_id: "f-protocol.md", size: 1 }]);
    expect(sampleChanges(before, recorded).skillWide).toEqual([]);
    const replaced = skill({ files: [file("protocol.md", "reference", { id: "f-new-revision" }), file("template.docx", "template")] });
    expect(sampleChanges(replaced, recorded)).toMatchObject({ skillWide: ["The input documents changed."], sections: ["strength", "background", "bridging"] });
    // A document from before input_record still compares its source ids.
    expect(sampleChanges(replaced, iterationOf(before, units)).skillWide).toEqual([]);
  });
});

describe("what a viewer sees of a test document", () => {
  const item = {
    id: "it01",
    output: "# x",
    input_files: ["creator-secret-name.md", "mine.md"],
    units: [
      unit({ citations: [{ sourceId: "upload:skill-xy-1234:creator-secret-name.md", locator: "creator-secret-name.md §3" }], sources: ["upload:skill-xy-1234:creator-secret-name.md"] }),
    ] as unknown as Record<string, unknown>[],
    source_ids: ["upload:skill-xy-1234:creator-secret-name.md", "upload:skill-xy-1234:mine.md"],
    input_record: [{ id: "upload:skill-xy-1234:creator-secret-name.md", file_id: "f1", size: 1 }, { id: "upload:skill-xy-1234:mine.md", file_id: "f2", size: 1 }],
    answers: { strength: "10 mg" },
    fallback: { code: "inputs_not_extractable", files: ["creator-secret-name.pdf", "mine.pdf"] },
    input_notes: { excluded: ["creator-secret-name.mp4"], noTextLayer: ["creator-secret-name.pdf", "mine.pdf"], pagesCapped: ["creator-secret-name.pdf"], pagesShown: ["12"] },
  };

  it("names a file the SME may not see only as a skill document, keeping the locator's position", () => {
    const seen = withVisibleSources(item, new Set(["mine.md", "mine.pdf"]), "skill-xy-1234");
    // input_files is filtered by the access rules themselves (skills/access.ts toDetail).
    expect(JSON.stringify({ ...seen, input_files: [] })).not.toContain("creator-secret-name");
    expect(readSampleUnits(seen.units)[0].citations).toEqual([{ sourceId: "upload:hidden", locator: "Skill document §3" }]);
    expect(seen.source_ids).toEqual(["upload:hidden", "upload:skill-xy-1234:mine.md"]);
    expect(seen.fallback).toEqual({ code: "inputs_not_extractable", files: ["a skill document", "mine.pdf"] });
    expect(seen.input_notes).toEqual({ excluded: ["a skill document"], noTextLayer: ["a skill document", "mine.pdf"], pagesCapped: ["a skill document"], pagesShown: ["12"] });
    expect(seen.answers).toEqual({ strength: "10 mg" });
  });

  it("carries no section text, sources, answers, test case or file names for a viewer who sees no content", () => {
    const none = withoutSampleContent({ ...item, test_inputs: "CASE-TEXT A 10 mg tablet." });
    expect(none.test_inputs).toBe("");
    expect(none).toMatchObject({ units: [], source_ids: [], input_record: [], answers: {}, fallback: { code: "inputs_not_extractable", files: [] }, input_notes: {} });
    expect(JSON.stringify({ ...none, input_files: [] })).not.toMatch(/creator-secret-name|mine\.|10 mg/);
  });
});

describe("what a run sends", () => {
  const inputs = [{ key: "strength" }, { key: "route" }];

  it("sends only the current answers for inputs the skill asks for now, never a removed input's answer", () => {
    expect(currentAnswers({ strength: "10 mg", removed_input: "stale", route: "  " }, inputs)).toEqual({ strength: "10 mg" });
  });

  it("regenerates with the current answers only, not the base document's", () => {
    const base = { id: "it01", answers: { strength: "5 mg", removed_input: "stale" }, test_inputs: "" };
    expect(regenerateOptions(base, ["background"], { strength: "10 mg" }, inputs, "").answers).toEqual({ strength: "10 mg" });
  });

  it("regenerates with the base document's test case unless a new one is typed", () => {
    const base = { id: "it01", test_inputs: "A 10 mg tablet for adults." };
    expect(regenerateOptions(base, ["background"], {}, inputs, "")).toEqual({
      answers: {},
      section_ids: ["background"],
      base_iteration: "it01",
      test_inputs: "A 10 mg tablet for adults.",
    });
    expect(regenerateOptions(base, ["background"], {}, inputs, "A 5 mg tablet.").test_inputs).toBe("A 5 mg tablet.");
  });

  it("bounds the test case at the contract's limit for the author's instructions", () => {
    expect(TEST_CASE_MAX).toBe(LIMITS.instructions);
  });

  it("changes the test-run signature when a file is replaced, a section or the recipe changes, and only then", () => {
    const record = {
      id: "s1",
      version: "01",
      sections: [{ name: "Background", content: "**Expectation:** Summarise XY-1234." }],
      instructions: "Cite every claim.",
      files: [{ id: "f1", name: "protocol.md", kind: "reference", size: 10 }],
      iterations: [{ id: "it01" }],
    };
    const signature = testRunSignature(record);
    expect(testRunSignature({ ...record })).toBe(signature);
    expect(testRunSignature({ ...record, files: [{ ...record.files[0], id: "f2" }] })).not.toBe(signature);
    expect(testRunSignature({ ...record, sections: [{ name: "Background", content: "**Expectation:** Summarise XY-9999." }] })).not.toBe(signature);
    expect(testRunSignature({ ...record, instructions: "Cite every claim!" })).not.toBe(signature);
  });
});

describe("the test panel's state", () => {
  it("prunes an answer to an input the skill no longer asks for, keeping what was typed", () => {
    const inputs = [{ key: "strength", answer: "5 mg" }, { key: "route", answer: null }];
    expect(mergeAnswers({ removed_input: "stale", route: "oral" }, inputs)).toEqual({ strength: "5 mg", route: "oral" });
    expect(mergeAnswers({ strength: "10 mg" }, inputs)).toEqual({ strength: "10 mg" });
  });

  it("shows a section added since the document as a row Regenerate Changed requests, and a removed one as never requested", () => {
    const units = [unit({ sectionId: "strength" }), unit({ sectionId: "bridging", heading: "Bridging" })];
    const rows = changedRows(units, ["strength", "safety"], ["bridging"], [{ id: "strength", heading: "Strength", kind: "input" }, { id: "safety", heading: "Safety", kind: "evidence" }]);
    expect(rows.request).toEqual(["strength", "safety"]);
    expect(rows.added).toEqual([{ sectionId: "safety", heading: "Safety", kind: "evidence", change: "added" }]);
    expect(rows.removed).toEqual([{ sectionId: "bridging", heading: "Bridging", kind: "evidence", change: "removed" }]);
  });

  it("says a fallback is for inputs the agents cannot read as text, naming the files", () => {
    expect(fallbackNotice(["a.pdf", "clip.mp4"])).toBe(
      "Ran without the document agents because these are inputs the document agents can't read as text (for example PDFs, images or video): a.pdf, clip.mp4. Upload .docx, .md or .txt versions to test sections, conditions and source mapping.",
    );
  });
});
