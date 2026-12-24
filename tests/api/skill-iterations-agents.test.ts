import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { pixelsToPng } from "@/server/skills/figures";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { inputNotice, readSampleUnits } from "@/lib/sampleRun";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { POST as comment } from "../../src/app/api/skills/[skillId]/comments/route";
import { GET as testRun } from "../../src/app/api/skills/[skillId]/test-run/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

// The Skill Builder's test document against a fake document agents service: AGENTS_URL is a loopback origin, so no
// token is fetched, and fetch is replaced, so nothing leaves the process. The fake answers each run with a unit per
// section it was asked for, as the agents' composer would for a synthetic skill, and keeps the request it was sent.

const FILE_TEXT = "SYNTHETIC-FILE-TEXT XY-1234 tablets are 5 mg and 10 mg.";
// The seeded skill's only template, not in storage, so the agents are told its name without its sections.
const FOLLOW_TEMPLATE = 'Follow the layout of the template "template.docx".';
const TESTER_TEXT = "SYNTHETIC-TESTER-TEXT XY-1234 tablets are 20 mg.";

let deps: Deps;
let db: MemoryDatabase;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let sent: GenerationRequest[];
let logged: string[];
let calls: number;
// What the fake /extract was sent, and how it answers a file (by name); a file it has no answer for gets 404, as from
// agents without /extract.
let extracts: { fileName: string; mediaType: string; options?: { images: boolean; renderPages: boolean } }[];
let extractAnswers: Record<string, (options: { images: boolean; renderPages: boolean } | undefined) => Response>;

const PAGE_PNG = () => pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(90), false)!;
const extractJson = (fileName: string, fields: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      contract: "docgen-extract",
      version: "1",
      fileName,
      mediaType: fileName.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      pages: 2,
      text: "[[page 1]]\nStability\n\nSYNTHETIC-PDF-TEXT XY-1234 assay held at 25 C.\n[[page 2]]\nChart 1: Assay over time\nMonth | Assay\n0 | 100",
      truncated: false,
      images: [],
      charts: [{ page: 2, title: "Assay over time", table: [["Month", "Assay"], ["0", "100"]] }],
      warnings: [],
      ...fields,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const envelope = (run: GenerationRequest, seq: number, type: string, data: Record<string, unknown>, sectionId?: string) => ({
  contract: CONTRACT,
  version: "1",
  runId: `run-${sent.length}`,
  seq,
  type,
  agent: type === "unit" ? `${sectionId}_writer` : "orchestrator",
  ...(sectionId ? { sectionId } : {}),
  correlationId: run.correlationId,
  data,
});

function unitFor(run: GenerationRequest, sectionId: string) {
  const section = run.sections.find((item) => item.id === sectionId)!;
  if (section.kind === "input") {
    const value = run.inputs[section.inputKey!];
    return { sectionId, heading: section.heading, contentMd: value ?? "", status: value ? "FILLED_CITED" : "NEEDS_AUTHOR", citations: [] };
  }
  if (section.appliesWhen && !section.appliesWhen.oneOf.includes(run.inputs.strength ?? "")) {
    return { sectionId, heading: section.heading, contentMd: "", status: "NOT_APPLICABLE", citations: [] };
  }
  const source = (run.inlineSources ?? []).find((item) => section.sources.includes(item.id));
  return {
    sectionId,
    heading: section.heading,
    contentMd: `Run ${sent.length}: ${section.heading} from the synthetic sources.`,
    status: source ? "FILLED_CITED" : "NEEDS_AUTHOR",
    citations: source ? [{ sourceId: source.id, locator: `${source.title} §1` }] : [],
  };
}

function answer(run: GenerationRequest): string {
  const units = run.sections.map((section, index) =>
    envelope(run, index + 1, "unit", { index, total: run.sections.length, unit: unitFor(run, section.id) }, section.id),
  );
  const done = envelope(run, units.length + 1, "done", { documentId: run.documentId, generated: units.length, byStatus: {}, partial: false, sample: true });
  return [...units, done].map((event) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen: event } })}\n\n`).join("");
}

const fakeAgents = (async (url: string | URL | Request, init?: RequestInit) => {
  calls += 1;
  if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
  if (String(url).endsWith("/extract")) {
    const request = JSON.parse(String(init?.body)) as (typeof extracts)[number];
    extracts.push({ fileName: request.fileName, mediaType: request.mediaType, options: request.options });
    const reply = extractAnswers[request.fileName];
    return reply ? reply(request.options) : new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
  }
  const body = JSON.parse(String(init?.body)) as { newMessage: { parts: { text: string }[] } };
  const run = JSON.parse(body.newMessage.parts[0].text) as GenerationRequest;
  sent.push(run);
  return new Response(answer(run), { status: 200, headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;

const capture = (...args: unknown[]) => {
  logged.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
};

const SECTIONS = [
  { name: "Strength", content: "**Expectation:** The XY-1234 strength.", metadata: { kind: "input", input_key: "strength" } },
  { name: "Background", content: "**Expectation:** Summarise XY-1234.\n**Sources:** Protocol" },
  { name: "Bridging", content: "**Expectation:** Bridge the strengths.", metadata: { applies_when: { field: "strength", one_of: ["10 mg"] } } },
];

async function seed(fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({
    id: "s1",
    name: "XY-1234 Brief",
    owner: roster.maya.email,
    status: "draft",
    version: "01",
    document_type: "Dose Brief",
    description: "Writes a synthetic dose brief.",
    instructions: "Cite every claim.",
    sections: SECTIONS,
    files: [
      { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      { id: "f2", name: "template.docx", kind: "template", stage: "creation", uploaded_by: roster.maya.email },
    ],
    ...fields,
  });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
  return record;
}

async function upload(name: string, text: string) {
  await deps.objects.writeBytes(documentFilePath("s1", name), Buffer.from(text, "utf8"), "text/markdown");
}

const post = (cookie: string, body: unknown) => iterate(request("/api/skills/s1/iterations", "POST", cookie, body), withParams({ skillId: "s1" }));
const view = (cookie: string) => testRun(request("/api/skills/s1/test-run", "GET", cookie), withParams({ skillId: "s1" }));

beforeEach(async () => {
  sent = [];
  logged = [];
  calls = 0;
  extracts = [];
  extractAnswers = {};
  db = new MemoryDatabase();
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai });
  roster = await seedRoster(deps);
  setDeps(deps);
  await upload("protocol.md", FILE_TEXT);
  vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
  vi.stubGlobal("fetch", fakeAgents);
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(capture);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDeps(undefined);
});

describe("POST /api/skills/{skillId}/iterations with the document agents", () => {
  it("sends a sample request built from the draft skill, its input files as inline sources, and stores the result as sections", async () => {
    await seed();
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    expect(genai.requests).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sample: true,
      skillVersion: "01",
      skillId: "s1",
      sourceIds: ["upload:s1:protocol.md"],
      inlineSources: [{ id: "upload:s1:protocol.md", title: "protocol.md", text: FILE_TEXT }],
      inputs: { strength: "10 mg" },
    });
    expect(sent[0].sections.map((section) => section.id)).toEqual(["strength", "background", "bridging"]);

    const body = await response.json();
    const iteration = body.iterations.at(-1);
    expect(iteration).toMatchObject({ engine: "agents", answers: { strength: "10 mg" }, source_ids: ["upload:s1:protocol.md"], input_files: ["protocol.md"] });
    const units = readSampleUnits(iteration.units);
    expect(units.map((unit) => [unit.sectionId, unit.status, unit.agent])).toEqual([
      ["strength", "FILLED_CITED", "strength_writer"],
      ["background", "FILLED_CITED", "background_writer"],
      ["bridging", "FILLED_CITED", "bridging_writer"],
    ]);
    expect(units[1].citations).toEqual([{ sourceId: "upload:s1:protocol.md", locator: "protocol.md §1" }]);
    // "Protocol" names protocol.md by its file name, and one input needs no note.
    expect(units[1].sources).toEqual(["upload:s1:protocol.md"]);
    expect(units[1].sourceNote).toBe("");
    expect(iteration.input_notes).toBeUndefined();
    expect(iteration.output).toContain("# XY-1234 Brief");
    expect(iteration.output).toContain("## 2. Background\n\nRun 1: 2. Background from the synthetic sources.");
  });

  it("appends the images from a Word source after the sections the agents wrote", async () => {
    const chart = pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(128), false)!;
    const docx = zipSync({
      "word/document.xml": strToU8("<w:document><w:t>Exposure rose.</w:t></w:document>"),
      "word/media/image1.png": chart,
    });
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "report.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await deps.objects.writeBytes(documentFilePath("s1", "report.docx"), docx, "application/zip");
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    const body = await response.json();
    expect(response.status).toBe(200);
    const output = body.iterations.at(-1).output as string;
    expect(output).toContain("## Figures");
    expect(output).toContain("![Figure 1 from report.docx](/api/skills/s1/files/f3/figures/1)");
    expect(output).toContain("*Source: [report.docx](/api/skills/s1/files/f3)*");
  });

  it("places the images under the template's figure section, with no appendix, and keeps the unit as written", async () => {
    const chart = pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(128), false)!;
    const docx = zipSync({
      "word/document.xml": strToU8("<w:document><w:t>Exposure rose.</w:t></w:document>"),
      "word/media/image1.png": chart,
    });
    await seed({
      sections: [...SECTIONS.slice(0, 2), { name: "Supportive Figures", content: "**Expectation:** The study's figures." }],
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "report.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await deps.objects.writeBytes(documentFilePath("s1", "report.docx"), docx, "application/zip");
    const body = await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json();
    const iteration = body.iterations.at(-1);
    const output = iteration.output as string;
    expect(output).not.toContain("## Figures");
    const section = output.slice(output.indexOf("Supportive Figures\n"));
    expect(section).toMatch(/^Supportive Figures\n\nRun 1: [^\n]*\n\n!\[Figure 1 from report\.docx\]\(\/api\/skills\/s1\/files\/f3\/figures\/1\)/);
    const unit = readSampleUnits(iteration.units).find((item) => /Figures/.test(item.heading));
    expect(unit?.contentMd).not.toContain("![Figure");
  });

  it("tests the skill's conditions: a section whose condition the answer does not meet is not applicable", async () => {
    await seed();
    const body = await (await post(roster.cookie(roster.maya), { answers: { strength: "5 mg" } })).json();
    const units = readSampleUnits(body.iterations.at(-1).units);
    expect(units.find((unit) => unit.sectionId === "bridging")).toMatchObject({ status: "NOT_APPLICABLE", note: "" });
    expect(body.iterations.at(-1).output).toContain("_Not applicable under the skill's conditions._");
  });

  it("refuses an answer to an input the skill does not ask for, and calls nothing", async () => {
    await seed();
    const response = await post(roster.cookie(roster.maya), { answers: { colour: "blue" } });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("unknown_input");
    expect(calls).toBe(0);
  });

  it("sends a PDF input to the agents through /extract, its page markers and chart tables kept once, and calls no model", async () => {
    await seed({ files: [{ id: "f1", name: "protocol.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    await upload("protocol.pdf", "%PDF-1.7 synthetic");
    extractAnswers["protocol.pdf"] = () => extractJson("protocol.pdf");
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    expect(genai.requests).toHaveLength(0);
    expect(extracts).toEqual([{ fileName: "protocol.pdf", mediaType: "application/pdf", options: { images: true, renderPages: true } }]);
    const [source] = sent[0].inlineSources!;
    expect(source).toMatchObject({ id: "upload:s1:protocol.pdf", title: "protocol.pdf" });
    expect(source.text.startsWith("[[page 1]]\nStability")).toBe(true);
    expect(source.text).toContain("\n[[page 2]]\n");
    expect(source.text.match(/Month \| Assay/g)).toHaveLength(1);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration).toMatchObject({ engine: "agents", source_ids: ["upload:s1:protocol.pdf"] });
    expect(iteration.fallback).toBeUndefined();
    expect(iteration.input_notes).toBeUndefined();
    expect(logged.some((line) => line.includes("SYNTHETIC-PDF-TEXT") || line.includes("protocol.pdf"))).toBe(false);
  });

  it("handles mixed inputs file by file: text, an extracted PDF, an image as a figure, a video left out and named", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "study-report.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "logo.jpeg", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f4", name: "figure.png", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f5", name: "walkthrough.mp4", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("study-report.pdf", "%PDF-1.7 synthetic");
    await upload("logo.jpeg", "tiny synthetic logo");
    await deps.objects.writeBytes(documentFilePath("s1", "figure.png"), PAGE_PNG(), "image/png");
    await upload("walkthrough.mp4", "synthetic video");
    extractAnswers["study-report.pdf"] = () =>
      extractJson("study-report.pdf", { images: [{ page: 2, index: 0, kind: "raster", mime: "image/png", width: 80, height: 80, bytes: Buffer.from(PAGE_PNG()).toString("base64") }] });
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    expect(genai.requests).toHaveLength(0);
    expect(extracts.map((item) => item.fileName)).toEqual(["study-report.pdf"]);
    expect(sent[0].inlineSources!.map((item) => item.id)).toEqual(["upload:s1:protocol.md", "upload:s1:study-report.pdf"]);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.input_files).toEqual(["protocol.md", "study-report.pdf", "logo.jpeg", "figure.png", "walkthrough.mp4"]);
    expect(iteration.input_notes).toMatchObject({ excluded: ["walkthrough.mp4"] });
    const output = iteration.output as string;
    expect(output).toContain("![Figure 1 from study-report.pdf](/api/skills/s1/files/f2/figures/1)");
    expect(output).toContain("![Figure 2 from figure.png](/api/skills/s1/files/f4/figures/0)");
    expect(output).not.toContain("logo.jpeg](");
    expect(output).not.toContain("walkthrough.mp4");
    expect(await deps.objects.readBytes("skills/s1/figures/f2/1.png")).not.toBeNull();
  });

  it("gives a PDF with no text layer no text source, and its rendered pages as figures captioned by page", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "scan.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("scan.pdf", "%PDF-1.7 synthetic scan");
    const page = Buffer.from(PAGE_PNG()).toString("base64");
    extractAnswers["scan.pdf"] = () =>
      extractJson("scan.pdf", {
        text: "[[page 1]]\n[[page 2]]",
        charts: [],
        warnings: ["no_text_layer"],
        images: [1, 2].map((n) => ({ page: n, index: n - 1, kind: "rendered", mime: "image/png", width: 80, height: 80, bytes: page })),
      });
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    expect(extracts.map((item) => item.options)).toEqual([{ images: true, renderPages: true }]);
    expect(sent[0].inlineSources!.map((item) => item.id)).toEqual(["upload:s1:protocol.md"]);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.input_notes).toMatchObject({ noTextLayer: ["scan.pdf"] });
    expect(iteration.output).toContain("*Page 1 of [scan.pdf](/api/skills/s1/files/f2)*");
    expect(iteration.output).toContain("*Page 2 of [scan.pdf](/api/skills/s1/files/f2)*");

    const panel = await (await view(roster.cookie(roster.maya))).json();
    expect(panel.notes).toMatchObject({ noTextLayer: ["scan.pdf"], excluded: [] });
    expect(panel.notes.message).toBe("This run uses the document agents. scan.pdf has no text layer; its pages are included as images.");
  });

  it("says how many pages of a long scanned PDF are included when the agents capped its rendered pages", async () => {
    await seed({ files: [{ id: "f2", name: "long-scan.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    await upload("long-scan.pdf", "%PDF-1.7 synthetic scan");
    const page = Buffer.from(PAGE_PNG()).toString("base64");
    extractAnswers["long-scan.pdf"] = () =>
      extractJson("long-scan.pdf", {
        pages: 40,
        text: "[[page 1]]",
        charts: [],
        warnings: ["no_text_layer", "renders_capped"],
        images: Array.from({ length: 12 }, (_, i) => ({ page: i + 1, index: i, kind: "rendered", mime: "image/png", width: 80, height: 80, bytes: page })),
      });
    const iteration = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect(extracts).toHaveLength(1);
    expect(iteration.input_notes).toMatchObject({ noTextLayer: ["long-scan.pdf"], pagesCapped: ["long-scan.pdf"], pagesShown: ["12"] });
    const panel = await (await view(roster.cookie(roster.maya))).json();
    expect(panel.notes.message).toBe("This run uses the document agents. long-scan.pdf has no text layer; only the first 12 pages are included as images.");
  });

  it("extracts a file once: a repeated run and a regeneration read the cache, a replaced file is extracted again", async () => {
    await seed({ files: [{ id: "f1", name: "protocol.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email, size: 18 }] });
    await upload("protocol.pdf", "%PDF-1.7 synthetic");
    extractAnswers["protocol.pdf"] = () => extractJson("protocol.pdf");
    const first = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, section_ids: ["background"], base_iteration: first.id });
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(extracts).toHaveLength(1);
    expect(sent).toHaveLength(3);
    expect(sent[2].inlineSources![0].text).toBe(sent[0].inlineSources![0].text);
    expect(await deps.objects.list("skills/s1/figures/extract/f1/")).toEqual(["skills/s1/figures/extract/f1/18-v2.json"]);
    // A replacement is a new file id (files.ts addFile), so it is extracted again.
    const current = (await deps.skills.getCurrent("s1"))!;
    await deps.skills.append(
      SkillRecord.parse({ ...current.record, files: [{ id: "f9", name: "protocol.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email, size: 18 }] }),
      [],
      { writeKind: "manual_save", createdBy: "" },
    );
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(extracts).toHaveLength(2);
  });

  it("cuts an extracted text over 400,000 characters at a page marker, keeping its beginning, and says so", async () => {
    await seed({ files: [{ id: "f1", name: "long.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    await upload("long.pdf", "%PDF-1.7 synthetic");
    const pages = Array.from({ length: 10 }, (_, i) => `[[page ${i + 1}]]\n${"y".repeat(60_000)}`).join("\n");
    extractAnswers["long.pdf"] = () => extractJson("long.pdf", { text: pages, charts: [], pages: 10 });
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    const text = sent[0].inlineSources![0].text;
    expect(text.length).toBeLessThanOrEqual(400_000);
    expect(text.startsWith("[[page 1]]")).toBe(true);
    expect(text).toContain("[[page 6]]");
    expect(text).not.toContain("[[page 7]]");
    expect(text.endsWith("y")).toBe(true);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.input_notes).toMatchObject({ cut: ["long.pdf"] });
  });

  it("counts the run's files, not its text sources, for the source-matching note", async () => {
    // One text file beside a video: two uploads, so the unmatched declared source is noted.
    const SOURCED = [SECTIONS[0], { name: "Background", content: "**Expectation:** Summarise XY-1234.\n**Sources:** Investigator brochure" }, SECTIONS[2]];
    await seed({
      sections: SOURCED,
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "demo.mp4", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("demo.mp4", "synthetic video");
    const withVideo = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect(readSampleUnits(withVideo.units)[1].sourceNote).toContain('Declared sources "Investigator brochure" matched none');

    // A lone scanned PDF: no text source, one upload, so no note.
    const current = (await deps.skills.getCurrent("s1"))!;
    await deps.skills.append(SkillRecord.parse({ ...current.record, files: [{ id: "f3", name: "scan.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] }), [], {
      writeKind: "manual_save",
      createdBy: "",
    });
    await upload("scan.pdf", "%PDF-1.7 synthetic scan");
    extractAnswers["scan.pdf"] = () => extractJson("scan.pdf", { text: "[[page 1]]", charts: [], warnings: ["no_text_layer"] });
    const scanned = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect(sent.at(-1)!.inlineSources ?? []).toEqual([]);
    expect(readSampleUnits(scanned.units)[1].sourceNote).toBe("");
  });

  it("names a file the extractor ran out of time on: read only partly, or left out with no text, and never cached", async () => {
    await seed({
      files: [
        { id: "f1", name: "slow.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "stalled.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("slow.pdf", "%PDF-1.7 synthetic");
    await upload("stalled.pdf", "%PDF-1.7 synthetic");
    extractAnswers["slow.pdf"] = () => extractJson("slow.pdf", { text: "[[page 1]]\nSYNTHETIC first page only.", charts: [], warnings: ["time_budget"] });
    extractAnswers["stalled.pdf"] = () => extractJson("stalled.pdf", { text: "", charts: [], warnings: ["time_budget"] });
    const iteration = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect(sent[0].inlineSources!.map((item) => item.id)).toEqual(["upload:s1:slow.pdf"]);
    expect(iteration.input_notes).toMatchObject({ partial: ["slow.pdf"], outOfTime: ["stalled.pdf"] });
    expect(inputNotice(iteration.input_notes)).toBe(
      "This run uses the document agents. slow.pdf was read only partly: the extractor ran out of time. Left out: stalled.pdf (the extractor ran out of time before reading any text).",
    );
    expect(await deps.objects.list("skills/s1/figures/extract/")).toEqual([]);
  });

  it("leaves out a file the agents refuse, with a note saying why, and runs the rest", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "locked.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "locked.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("locked.pdf", "%PDF-1.7 synthetic");
    await upload("locked.docx", "synthetic");
    const encrypted = () => new Response(JSON.stringify({ error: { code: "encrypted", message: "synthetic" } }), { status: 422 });
    extractAnswers["locked.pdf"] = encrypted;
    extractAnswers["locked.docx"] = encrypted;
    const iteration = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect(sent[0].inlineSources!.map((item) => item.id)).toEqual(["upload:s1:protocol.md"]);
    expect(iteration.input_notes).toMatchObject({ encrypted: ["locked.pdf", "locked.docx"] });
    expect(iteration.output).not.toContain("locked.");
  });

  it("reads a Word file itself when /extract is not there, keeping its paragraphs", async () => {
    await seed({ files: [{ id: "f1", name: "protocol.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    const docx = zipSync({ "word/document.xml": strToU8("<w:document><w:body><w:p><w:r><w:t>1. Scope</w:t></w:r></w:p><w:p><w:r><w:t>XY-1234 is </w:t></w:r><w:r><w:t>synthetic.</w:t></w:r></w:p></w:body></w:document>") });
    await deps.objects.writeBytes(documentFilePath("s1", "protocol.docx"), docx, "application/octet-stream");
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(extracts.map((item) => item.fileName)).toEqual(["protocol.docx"]);
    expect(sent[0].inlineSources).toEqual([{ id: "upload:s1:protocol.docx", title: "protocol.docx", text: "1. Scope\n\nXY-1234 is synthetic." }]);
  });

  it("uses /extract's text for a Word file when it answers", async () => {
    await seed({ files: [{ id: "f1", name: "protocol.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    await upload("protocol.docx", "synthetic docx bytes");
    extractAnswers["protocol.docx"] = () => extractJson("protocol.docx", { text: "# Scope\n\nSYNTHETIC-DOCX XY-1234 scope.", charts: [], pages: 1 });
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(sent[0].inlineSources![0].text).toBe("# Scope\n\nSYNTHETIC-DOCX XY-1234 scope.");
  });

  it("still uses the agents for .docx-only inputs", async () => {
    const { zipSync, strToU8 } = await import("fflate");
    await seed({ files: [{ id: "f1", name: "protocol.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    const docx = zipSync({ "word/document.xml": strToU8("<w:document><w:body><w:p><w:r><w:t>XY-1234 is a synthetic tablet.</w:t></w:r></w:p></w:body></w:document>") });
    await deps.objects.writeBytes(documentFilePath("s1", "protocol.docx"), docx, "application/octet-stream");
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } });
    expect(response.status).toBe(200);
    expect(genai.requests).toHaveLength(0);
    expect(sent[0].inlineSources).toEqual([{ id: "upload:s1:protocol.docx", title: "protocol.docx", text: "XY-1234 is a synthetic tablet." }]);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.engine).toBe("agents");
    expect(iteration.fallback).toBeUndefined();
  });

  it("regenerates some sections with a PDF input, which no longer sends the run to the model path", async () => {
    await seed();
    const first = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const current = (await deps.skills.getCurrent("s1"))!;
    const withPdf = SkillRecord.parse({
      ...current.record,
      files: [...current.record.files, { id: "f9", name: "report.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }],
    });
    await deps.skills.append(withPdf, [], { writeKind: "manual_save", createdBy: "" });
    await upload("report.pdf", "%PDF-1.7 synthetic");
    extractAnswers["report.pdf"] = () => extractJson("report.pdf");
    const response = await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: first.id });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[1].inlineSources!.map((item) => item.id)).toEqual(["upload:s1:protocol.md", "upload:s1:report.pdf"]);
    expect(genai.requests).toHaveLength(0);
  });

  it("refuses a missing PDF input by name before choosing the model path, and stores nothing", async () => {
    await seed({ files: [{ id: "f1", name: "study-report.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    genai.script("# Title\n\nBody.");
    const before = (db.rows.get("skill_versions") ?? []).length;
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "test_source_missing", details: { file: "study-report.pdf" } });
    expect(genai.requests).toHaveLength(0);
    expect(calls).toBe(0);
    expect((db.rows.get("skill_versions") ?? []).length).toBe(before);
  });

  it("refuses a missing input among readable ones on the agents path too, and stores nothing", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "gone.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    const before = (db.rows.get("skill_versions") ?? []).length;
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "test_source_missing", details: { file: "gone.md" } });
    expect(calls).toBe(0);
    expect((db.rows.get("skill_versions") ?? []).length).toBe(before);
  });

  it("refuses an extractable input document with no text in it, by name", async () => {
    await seed({ files: [{ id: "f1", name: "empty.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] });
    await upload("empty.md", "   ");
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "test_source_unreadable", details: { file: "empty.md" } });
    expect(calls).toBe(0);
  });

  it("lets an assigned tester run it on only their own input documents, never the creator's, without changing the recipe", async () => {
    await seed({
      status: "mvp-review",
      testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "mine.md", kind: "test-input", stage: "testing", uploaded_by: roster.sarah.email },
      ],
    });
    await upload("mine.md", TESTER_TEXT);
    const response = await post(roster.cookie(roster.sarah), { rules: "Tester rewrite." });
    expect(response.status).toBe(200);
    expect(sent[0].inlineSources).toEqual([{ id: "upload:s1:mine.md", title: "mine.md", text: TESTER_TEXT }]);
    const body = await response.json();
    expect(body.instructions).toBe("Cite every claim.");
    expect(body.iterations.at(-1).generated_by).toBe(roster.sarah.name);
  });

  it("refuses a stranger", async () => {
    await seed({ status: "mvp-review" });
    expect((await post(roster.cookie(roster.jordan), {})).status).toBe(403);
    expect(calls).toBe(0);
  });

  it("regenerates only the sections asked for, keeping every other section's unit unchanged", async () => {
    await seed();
    const first = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, section_ids: ["background"], base_iteration: first.id });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[1].sections.map((section) => section.id)).toEqual(["background"]);
    const second = (await response.json()).iterations.at(-1);
    expect(second).toMatchObject({ based_on: first.id, regenerated_sections: ["background"] });
    const before = readSampleUnits(first.units);
    const after = readSampleUnits(second.units);
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
    expect(after[1]).toMatchObject({ contentMd: "Run 2: 2. Background from the synthetic sources.", generatedIn: second.id });
  });

  it("refuses to regenerate from a base that is not a test document, or not one written as sections", async () => {
    await seed();
    const unknown = await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: "nope" });
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error.code).toBe("base_iteration_not_found");
    vi.stubEnv("AGENTS_URL", "");
    genai.script("# Title\n\nBody.");
    const modelRun = (await (await post(roster.cookie(roster.maya), {})).json()).iterations.at(-1);
    vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
    const response = await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: modelRun.id });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("regenerate_needs_sections");
  });

  it("refuses a tester a base that is the owner's run, or another tester's, before copying anything", async () => {
    await seed({
      status: "mvp-review",
      testers: [
        { email: roster.sarah.email, name: roster.sarah.name },
        { email: roster.sam.email, name: roster.sam.name },
      ],
    });
    const ownerRun = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const samRun = (await (await post(roster.cookie(roster.sam), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const before = (db.rows.get("skill_versions") ?? []).length;
    for (const base of [ownerRun.id, samRun.id]) {
      const response = await post(roster.cookie(roster.sarah), { section_ids: ["background"], base_iteration: base });
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("base_iteration_not_found");
    }
    expect((db.rows.get("skill_versions") ?? []).length).toBe(before);
    expect(sent).toHaveLength(2);
    // Their own run is a base they may use; and the owner may not take a tester's run as a base either.
    const sarahRun = (await (await post(roster.cookie(roster.sarah), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    expect((await post(roster.cookie(roster.sarah), { section_ids: ["background"], base_iteration: sarahRun.id })).status).toBe(200);
    expect((await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: sarahRun.id })).status).toBe(404);
  });

  it("regenerates with the base document's test case when none is given, and records it", async () => {
    await seed();
    const first = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, test_inputs: "A 10 mg tablet for adults." })).json()).iterations.at(-1);
    const second = (await (await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: first.id })).json()).iterations.at(-1);
    expect(sent[1].instructions).toBe(`A 10 mg tablet for adults.\n\n${FOLLOW_TEMPLATE}`);
    expect(second.test_inputs).toBe("A 10 mg tablet for adults.");
    await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: first.id, test_inputs: "A 5 mg tablet." });
    expect(sent[2].instructions).toBe(`A 5 mg tablet.\n\n${FOLLOW_TEMPLATE}`);
  });

  it("tells the agents the template's sections in order, the one chosen when there are two, and records it", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "template.docx", kind: "template", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f3", name: "short-form.md", kind: "template", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await upload("short-form.md", "1.0 Purpose\n\nWhy.\n\n2.0 Scope\n\nWhat.\n\n3.0 Results\n\nFindings.");
    const run = (await (await post(roster.cookie(roster.maya), { test_inputs: "A 10 mg tablet.", template: "short-form.md" })).json()).iterations.at(-1);
    expect(sent[0].instructions).toBe('A 10 mg tablet.\n\nFollow the layout of the template "short-form.md". Its sections, in order: 1 Purpose; 2 Scope; 3 Results.');
    expect(run).toMatchObject({ template: "short-form.md", test_inputs: "A 10 mg tablet." });
    // A regeneration keeps its base document's template.
    await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: run.id });
    expect(sent[1].instructions).toContain('template "short-form.md"');
    // With two templates and none chosen, the agents are told of neither.
    await post(roster.cookie(roster.maya), { test_inputs: "A 5 mg tablet." });
    expect(sent[2].instructions).toBe("A 5 mg tablet.");
    const unknown = await post(roster.cookie(roster.maya), { template: "other.docx" });
    expect([unknown.status, (await unknown.json()).error.code]).toEqual([422, "unknown_template"]);
  });

  it("marks a requested section as not generated when the regeneration stops before writing it", async () => {
    await seed();
    const first = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    // The agents write the governing input section, then stop before the requested one.
    vi.stubGlobal("fetch", (async (_url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
      const run = JSON.parse(JSON.parse(String(init?.body)).newMessage.parts[0].text) as GenerationRequest;
      sent.push(run);
      const strength = envelope(run, 1, "unit", { index: 0, total: 2, unit: unitFor(run, "strength") }, "strength");
      const error = envelope(run, 2, "error", { code: "sub_agent_timeout", message: "m", nextSectionId: "bridging" });
      const body = [strength, error].map((event) => `data: ${JSON.stringify({ customMetadata: { docgen: event } })}\n\n`).join("");
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch);
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, section_ids: ["bridging"], base_iteration: first.id });
    expect(response.status).toBe(200);
    const second = (await response.json()).iterations.at(-1);
    const units = readSampleUnits(second.units);
    expect(units.find((unit) => unit.sectionId === "bridging")).toMatchObject({ status: "NOT_GENERATED", contentMd: "", generatedIn: second.id });
    expect(units.find((unit) => unit.sectionId === "background")).toEqual(readSampleUnits(first.units).find((unit) => unit.sectionId === "background"));
    expect(second.stop).toMatchObject({ code: "sub_agent_timeout" });
  });

  it("never writes a file's text, an answer or the tester's test case to a log line", async () => {
    await seed();
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "SYNTHETIC-ANSWER-10" }, test_inputs: "SYNTHETIC-TEST-CASE" });
    expect(response.status).toBe(200);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.some((line) => line.includes("skills.sample"))).toBe(true);
    for (const line of logged) {
      expect(line).not.toContain("SYNTHETIC-FILE-TEXT");
      expect(line).not.toContain("SYNTHETIC-ANSWER-10");
      expect(line).not.toContain("SYNTHETIC-TEST-CASE");
    }
    expect(sent[0].instructions).toBe(`SYNTHETIC-TEST-CASE\n\n${FOLLOW_TEMPLATE}`);
  });

  it("refuses a run the agents refuse before any section, storing nothing", async () => {
    await seed();
    vi.stubGlobal("fetch", (async () => new Response(JSON.stringify({ error: { code: "invalid_request", message: "m" } }), { status: 422 })) as typeof fetch);
    const before = (db.rows.get("skill_versions") ?? []).length;
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("agents_refused");
    expect((db.rows.get("skill_versions") ?? []).length).toBe(before);
  });
});

describe("without the document agents configured", () => {
  it("falls back to the model path's one call, unchanged", async () => {
    vi.stubEnv("AGENTS_URL", "");
    vi.stubEnv("DOCGEN_AGENTS_URL", "");
    genai.script("# Title\n\nBody one.\n\n[[PAGE BREAK]]\n\n## Two\n\nBody two.\n\n[[PAGE BREAK]]\n\n## Three\n\nBody three.");
    await seed();
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(200);
    expect(calls).toBe(0);
    expect(genai.requests).toHaveLength(1);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.engine).toBeUndefined();
    expect(iteration.units).toBeUndefined();
  });

  it("refuses to regenerate some sections rather than regenerate the whole document", async () => {
    vi.stubEnv("AGENTS_URL", "");
    vi.stubEnv("DOCGEN_AGENTS_URL", "");
    await seed();
    const response = await post(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: "x" });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("regenerate_needs_agents");
    expect(genai.requests).toHaveLength(0);
  });
});

describe("comments on a test document written as sections", () => {
  it("carry the section's id, and refuse one that is not in the document", async () => {
    await seed({ status: "mvp-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });
    const iteration = (await (await post(roster.cookie(roster.sarah), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const send = (sectionId: string) =>
      comment(
        request("/api/skills/s1/comments", "POST", roster.cookie(roster.sarah), { body: "Cite the table.", iteration_id: iteration.id, page: 1, section: "2. Background", section_id: sectionId }),
        withParams({ skillId: "s1" }),
      );
    const ok = await send("background");
    expect(ok.status).toBe(200);
    expect((await ok.json()).comments.at(-1)).toMatchObject({ section: "2. Background", section_id: "background" });
    expect((await send("nope")).status).toBe(422);
  });
});

describe("what an SME tester sees", () => {
  it("never sends the creator's files on a tester's run, so no citation can name one (DF-12)", async () => {
    await seed({ status: "mvp-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });
    const body = await (await post(roster.cookie(roster.sarah), { answers: { strength: "10 mg" } })).json();
    expect(sent[0].inlineSources ?? []).toEqual([]);
    const iteration = body.iterations.at(-1);
    expect(JSON.stringify(iteration.units)).not.toContain("protocol.md");
    expect(readSampleUnits(iteration.units)[1].citations).toEqual([]);
  });
});

describe("GET /api/skills/{skillId}/test-run", () => {
  it("says the agents write the test document, asks the skill's inputs, and names the sections an edit changed", async () => {
    await seed();
    const first = await (await view(roster.cookie(roster.maya))).json();
    expect(first).toMatchObject({ agents: true, changes: null });
    expect(first.inputs.map((item: { key: string }) => item.key)).toEqual(["strength"]);
    expect(first.sections.map((section: { id: string; kind: string }) => [section.id, section.kind])).toEqual([
      ["strength", "input"],
      ["background", "evidence"],
      ["bridging", "evidence"],
    ]);

    const iteration = (await (await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" } })).json()).iterations.at(-1);
    const unchanged = await (await view(roster.cookie(roster.maya))).json();
    expect(unchanged.changes).toEqual({ iterationId: iteration.id, sections: [], removed: [], skillWide: [] });
    expect(unchanged.inputs[0].answer).toBe("10 mg");

    const current = (await deps.skills.getCurrent("s1"))!;
    const edited = SkillRecord.parse({ ...current.record, sections: [SECTIONS[0], { name: "Background", content: "**Expectation:** Summarise XY-1234 in one line.\n**Sources:** Protocol" }, SECTIONS[2]] });
    await deps.skills.append(edited, [], { writeKind: "manual_save", createdBy: "" });
    const changed = await (await view(roster.cookie(roster.maya))).json();
    expect(changed.changes.sections).toEqual(["background"]);
  });

  it("says before the run only which inputs it leaves out, and nothing for PDFs and images", async () => {
    await seed({
      files: [
        { id: "f1", name: "a.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "logo.jpeg", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    const body = await (await view(roster.cookie(roster.maya))).json();
    expect(body.agents).toBe(true);
    expect(body.notes).toBeNull();
    const current = (await deps.skills.getCurrent("s1"))!;
    await deps.skills.append(
      SkillRecord.parse({ ...current.record, files: [...current.record.files, { id: "f3", name: "demo.mp4", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }] }),
      [],
      { writeKind: "manual_save", createdBy: "" },
    );
    const withVideo = await (await view(roster.cookie(roster.maya))).json();
    expect(withVideo.notes).toEqual({ excluded: ["demo.mp4"], tooLarge: [], noTextLayer: [], pagesCapped: [], pagesShown: [], message: "This run uses the document agents. Left out: demo.mp4 (video or unsupported)." });
    vi.stubEnv("AGENTS_URL", "");
    expect((await (await view(roster.cookie(roster.maya))).json()).notes).toBeNull();
  });

  it("is refused to anyone but the owner and the assigned testers", async () => {
    await seed();
    expect((await view(roster.cookie(roster.jordan))).status).toBe(403);
  });

  it("refuses a caller who may not test the skill before looking any sub skill up", async () => {
    // A section that names a sub skill, so a lookup would happen if the route resolved links before refusing.
    await seed({ sections: [...SECTIONS, { name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: "pk-table" } }] });
    const get = vi.spyOn(deps.skills, "get");
    const history = vi.spyOn(deps.skills, "history");
    expect((await view(roster.cookie(roster.jordan))).status).toBe(403);
    expect(get).not.toHaveBeenCalledWith("pk-table");
    expect(history).not.toHaveBeenCalledWith("pk-table");
  });

  it("refuses a tester assigned while the skill is a draft, as the iterations route does", async () => {
    await seed({ testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });
    const viewed = await view(roster.cookie(roster.sarah));
    expect(viewed.status).toBe(403);
    expect((await viewed.json()).error.code).toBe("sample_not_allowed");
    expect((await post(roster.cookie(roster.sarah), {})).status).toBe(403);
    expect(calls).toBe(0);
  });

  it("refuses with the agents client's typed error when the agents' address is misconfigured, sending nothing", async () => {
    await seed();
    vi.stubEnv("AGENTS_URL", "http://agents.example.com");
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("agents_unavailable");
    expect(calls).toBe(0);
  });
});

describe("the skill's structuring questions in a test run", () => {
  const QUESTION = "Is this an amendment?";
  const GUIDANCE = 'Follow the layout of the template "template.docx".';
  const withQuestions = () =>
    seed({
      structuring_questions: [QUESTION],
      sections: [{ ...SECTIONS[0], metadata: { kind: "input", input_key: "strength", question: "Which XY-1234 strength is this brief for?" } }, SECTIONS[1], SECTIONS[2]],
    });

  it("are asked beside the inputs, each input in the words its section declares", async () => {
    await withQuestions();
    const panel = await (await view(roster.cookie(roster.maya))).json();
    expect(panel.inputs).toEqual([expect.objectContaining({ key: "strength", question: "Which XY-1234 strength is this brief for?", answer: null })]);
    expect(panel.structuring).toEqual([{ kind: "structuring", key: QUESTION, question: QUESTION, answer: null, skipped: false }]);
  });

  it("go to the agents as the author's instructions after the test case, are stored on the document, and come back as the last answers", async () => {
    await withQuestions();
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, structuring: { [QUESTION]: "No, a first submission." }, test_inputs: "A 10 mg tablet for adults." });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].inputs).toEqual({ strength: "10 mg" });
    // The test case, the bound template's guidance (runTemplates.ts), then the structuring answers.
    expect(sent[0].instructions).toBe(`A 10 mg tablet for adults.\n\n${GUIDANCE}\n\nThe author's answers to the skill's questions:\n- Is this an amendment? Answer: No, a first submission.`);
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration).toMatchObject({ answers: { strength: "10 mg" }, structuring_answers: { [QUESTION]: "No, a first submission." }, test_inputs: "A 10 mg tablet for adults." });
    const panel = await (await view(roster.cookie(roster.maya))).json();
    expect(panel.structuring[0].answer).toBe("No, a first submission.");
    expect(panel.inputs[0].answer).toBe("10 mg");
    // Never logged: not the answer, not the question.
    expect(logged.join("\n")).not.toContain("first submission");
  });

  it("send only the guidance and the answers when there is no test case, and no answers when none is answered", async () => {
    await withQuestions();
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, structuring: { [QUESTION]: "Yes" } });
    expect(sent[0].instructions).toBe(`${GUIDANCE}\n\nThe author's answers to the skill's questions:\n- Is this an amendment? Answer: Yes`);
    await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, structuring: { [QUESTION]: "  " } });
    expect(sent[1].instructions).toBe(GUIDANCE);
  });

  it("refuse an answer to a question the skill does not ask, and call nothing", async () => {
    await withQuestions();
    const response = await post(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, structuring: { "Which market is it for?": "EU" } });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("unknown_question");
    expect(calls).toBe(0);
  });
});
