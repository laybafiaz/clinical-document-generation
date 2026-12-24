import { describe, expect, it } from "vitest";
import type { AgentsClient, ExtractInput, ExtractOutcome } from "@/server/agents/client";
import { EXTRACT_MEDIA_TYPES, LIMITS, MAX_INLINE_SOURCES, MAX_INLINE_TEXT_CHARS } from "@/server/agents/contract";
import { MemoryObjectStore } from "@/server/data/gcs";
import { prepareSampleInputs } from "@/server/skills/sample";
import { documentFilePath } from "@/server/skills/workspace";
import type { SkillFile } from "@/shared/api/skills";

// A test run's input documents as prepareSampleInputs hands them to the agents, against a fake /extract. Synthetic.

const SKILL = { id: "skill-xy-1234" };
const file = (name: string, size = 1): SkillFile => ({ id: `f-${name}`, name, kind: "reference", stage: "creation", content_type: "", size, uploaded_by: "" }) as SkillFile;

async function store(files: Record<string, string | Uint8Array>) {
  const objects = new MemoryObjectStore();
  for (const [name, data] of Object.entries(files)) {
    await objects.writeBytes(documentFilePath(SKILL.id, name), typeof data === "string" ? Buffer.from(data) : data, "application/octet-stream");
  }
  return objects;
}

function agents(text: (input: ExtractInput) => string | ExtractOutcome) {
  const calls: string[] = [];
  const client: AgentsClient = {
    generate: () => {
      throw new Error("not used");
    },
    extract: async (input) => {
      calls.push(input.fileName);
      const value = text(input);
      if (typeof value !== "string") return value;
      return {
        ok: true,
        result: { contract: "docgen-extract", version: "1", fileName: input.fileName, mediaType: input.mediaType, pages: 1, text: value, truncated: false, images: [], charts: [], warnings: [] },
      };
    },
  };
  return { client, calls };
}

const quiet = { log: () => undefined };

describe("prepareSampleInputs", () => {
  it("keeps the run's file order, gives each source its labels, and leaves the excluded out of the figures", async () => {
    const objects = await store({ "notes.md": "Synthetic notes.", "XY-1234_Stability_Study.pdf": "%PDF", "clip.mp4": "video", "logo.png": "png" });
    const files = [file("XY-1234_Stability_Study.pdf"), file("notes.md"), file("clip.mp4"), file("logo.png")];
    const { client } = agents(() => "[[page 1]]\nSynthetic stability.");
    const inputs = await prepareSampleInputs(objects, SKILL, files, client, quiet);
    expect(inputs.inlineSources.map((source) => source.title)).toEqual(["XY-1234_Stability_Study.pdf", "notes.md"]);
    expect(inputs.sources[0]).toEqual({ doc_id: "upload:skill-xy-1234:XY-1234_Stability_Study.pdf", labels: ["xy 1234 stability study", "reference"], upload: true });
    expect(inputs.figureFiles.map((item) => item.name)).toEqual(["XY-1234_Stability_Study.pdf", "notes.md", "logo.png"]);
    expect(inputs.notes.excluded).toEqual(["clip.mp4"]);
  });

  it("leaves out an extracted file once the run carries 20 sources, the text files taking their room first", async () => {
    const names = Array.from({ length: MAX_INLINE_SOURCES }, (_, i) => `t${i}.md`);
    const objects = await store({ ...Object.fromEntries(names.map((name) => [name, "Synthetic."])), "late.pdf": "%PDF" });
    const files = [file("late.pdf"), ...names.map((name) => file(name))];
    const inputs = await prepareSampleInputs(objects, SKILL, files, agents(() => "[[page 1]]\nSynthetic.").client, quiet);
    expect(inputs.inlineSources).toHaveLength(MAX_INLINE_SOURCES);
    expect(inputs.notes.overLimit).toEqual(["late.pdf"]);
  });

  it("cuts each extracted file to what is left of the run's 3,000,000 characters, at a page marker when one keeps half", async () => {
    const big = "y".repeat(LIMITS.inlineText);
    const names = Array.from({ length: 7 }, (_, i) => `t${i}.md`);
    const objects = await store({ ...Object.fromEntries(names.map((name) => [name, big])), "a.pdf": "%PDF", "b.pdf": "%PDF" });
    const files = [...names.map((name) => file(name)), file("a.pdf"), file("b.pdf")];
    const inputs = await prepareSampleInputs(objects, SKILL, files, agents(() => `[[page 1]]\n${"z".repeat(150_000)}\n[[page 2]]\n${"z".repeat(150_000)}`).client, quiet);
    const total = inputs.inlineSources.reduce((sum, source) => sum + source.text.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_INLINE_TEXT_CHARS);
    expect(inputs.inlineSources.map((source) => source.title).slice(-2)).toEqual(["a.pdf", "b.pdf"]);
    // a.pdf has 200,000 characters of room and is cut before its page 2; b.pdf gets the 50,000 left, cut hard.
    expect(inputs.inlineSources.at(-2)!.text).not.toContain("[[page 2]]");
    expect(inputs.inlineSources.at(-1)!.text.length).toBe(MAX_INLINE_TEXT_CHARS - 7 * LIMITS.inlineText - inputs.inlineSources.at(-2)!.text.length);
    expect(inputs.notes).toMatchObject({ cut: ["a.pdf", "b.pdf"], overLimit: [] });
  });

  it("never sends a file over 20 MiB, and names it", async () => {
    const objects = await store({ "huge.pdf": new Uint8Array(20 * 1024 * 1024 + 1) });
    const { client, calls } = agents(() => "unused");
    const inputs = await prepareSampleInputs(objects, SKILL, [file("huge.pdf")], client, quiet);
    expect(calls).toEqual([]);
    expect(inputs.notes.tooLarge).toEqual(["huge.pdf"]);
    expect(inputs.figureFiles).toEqual([]);
  });

  it("names each refusal by why, and leaves out a PDF whose extraction failed", async () => {
    const objects = await store({ "big.pdf": "%PDF", "broken.pdf": "%PDF", "down.pdf": "%PDF" });
    const outcomes: Record<string, ExtractOutcome> = {
      "big.pdf": { ok: false, code: "too_many_pages", upstreamStatus: 422 },
      "broken.pdf": { ok: false, code: "unreadable_document", upstreamStatus: 422 },
      "down.pdf": { ok: false, code: "timeout" },
    };
    const inputs = await prepareSampleInputs(objects, SKILL, [file("big.pdf"), file("broken.pdf"), file("down.pdf")], agents((input) => outcomes[input.fileName]).client, quiet);
    expect(inputs.inlineSources).toEqual([]);
    expect(inputs.notes).toMatchObject({ tooManyPages: ["big.pdf"], unread: ["broken.pdf", "down.pdf"] });
  });

  it("logs counts only, never a file's name or text", async () => {
    const objects = await store({ "secret-name.pdf": "%PDF" });
    const lines: string[] = [];
    await prepareSampleInputs(objects, SKILL, [file("secret-name.pdf")], agents(() => "[[page 1]]\nSYNTHETIC-SECRET").client, { log: (entry) => lines.push(JSON.stringify(entry)) });
    expect(lines.join("")).not.toMatch(/secret-name|SYNTHETIC-SECRET/);
    expect(lines.join("")).toContain('"outcome":"inputs"');
  });
});

// A workbook as the agents read it (docgen-extract 1.2): a sheet to a page, its name as a heading, its cells a table.
const WORKBOOK_TEXT = "[[page 1]]\n\n# Results\n\n| Batch | Assay |\n| --- | --- |\n| XY-1234-01 | 99.5 |\n\n[[page 2]]\n\n# Pull dates\n\n| Pulled |\n| --- |\n| 2026-10-11 |";

describe("prepareSampleInputs with an Excel workbook among the inputs", () => {
  it("reads the workbook through /extract under its own media type, beside a PDF, a Word file and a text file, and leaves only the video out", async () => {
    const objects = await store({ "XY-1234_Stability.pdf": "%PDF", "XY-1234_Batches.xlsx": "PK workbook", "cmc.docx": "PK docx", "notes.md": "Synthetic notes.", "clip.mp4": "video" });
    const files = [file("XY-1234_Stability.pdf"), file("XY-1234_Batches.xlsx"), file("cmc.docx"), file("notes.md"), file("clip.mp4")];
    const seen: ExtractInput[] = [];
    const { client, calls } = agents((input) => {
      seen.push(input);
      return input.mediaType === EXTRACT_MEDIA_TYPES.xlsx ? WORKBOOK_TEXT : "[[page 1]]\nSynthetic text.";
    });
    const inputs = await prepareSampleInputs(objects, SKILL, files, client, quiet);
    expect(calls).toEqual(["XY-1234_Stability.pdf", "XY-1234_Batches.xlsx", "cmc.docx"]);
    expect(seen[1].mediaType).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(inputs.inlineSources.map((source) => source.title)).toEqual(["XY-1234_Stability.pdf", "XY-1234_Batches.xlsx", "cmc.docx", "notes.md"]);
    // The page markers and the sheet headings are kept for the agents' chunker: each sheet is its own page to cite.
    expect(inputs.inlineSources[1].text).toBe(WORKBOOK_TEXT);
    expect(inputs.sources[1]).toEqual({ doc_id: "upload:skill-xy-1234:XY-1234_Batches.xlsx", labels: ["xy 1234 batche", "reference"], upload: true });
    expect(inputs.notes.excluded).toEqual(["clip.mp4"]);
    expect(inputs.figureFiles.map((item) => item.name)).toContain("XY-1234_Batches.xlsx");
  });

  it("caches the workbook's answer by file, so a second run does not extract it again", async () => {
    const objects = await store({ "XY-1234_Batches.xlsx": "PK workbook" });
    const { client, calls } = agents(() => WORKBOOK_TEXT);
    await prepareSampleInputs(objects, SKILL, [file("XY-1234_Batches.xlsx")], client, quiet);
    const again = await prepareSampleInputs(objects, SKILL, [file("XY-1234_Batches.xlsx")], client, quiet);
    expect(calls).toEqual(["XY-1234_Batches.xlsx"]);
    expect(again.inlineSources[0].text).toBe(WORKBOOK_TEXT);
  });

  it("names a workbook the agents refuse by why, and leaves out one whose extraction failed rather than reading it here", async () => {
    const objects = await store({ "wide.xlsx": "PK", "locked.xlsx": "PK", "down.xlsx": "PK", "old-agents.xlsx": "PK" });
    const outcomes: Record<string, ExtractOutcome> = {
      "wide.xlsx": { ok: false, code: "workbook_too_large", upstreamStatus: 422 },
      "locked.xlsx": { ok: false, code: "encrypted", upstreamStatus: 422 },
      "down.xlsx": { ok: false, code: "timeout" },
      // An agents build from before docgen-extract 1.2 refuses the media type.
      "old-agents.xlsx": { ok: false, code: "unsupported_media_type", upstreamStatus: 422 },
    };
    const names = Object.keys(outcomes);
    const inputs = await prepareSampleInputs(objects, SKILL, names.map((name) => file(name)), agents((input) => outcomes[input.fileName]).client, quiet);
    expect(inputs.inlineSources).toEqual([]);
    expect(inputs.notes).toMatchObject({ workbookTooLarge: ["wide.xlsx"], encrypted: ["locked.xlsx"], unread: ["down.xlsx", "old-agents.xlsx"], excluded: [] });
    expect(inputs.figureFiles).toEqual([]);
  });
});
