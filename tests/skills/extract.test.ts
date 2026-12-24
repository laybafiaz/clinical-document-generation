import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AgentsClient, ExtractInput } from "@/server/agents/client";
import { MemoryObjectStore } from "@/server/data/gcs";
import { deleteFigures, pixelsToPng } from "@/server/skills/figures";
import { cachedExtraction, cutText, extractCachePath, extractedFigures, extractedText, extractFile, scannedPagesShown } from "@/server/skills/extract";
import { withVisibleFigures } from "@/lib/sampleRun";
import type { SkillFile } from "@/shared/api/skills";

// A test run's PDF and Word inputs through the agents' /extract, against a fake client. Synthetic content only.

const FILE = { id: "f1", name: "XY-1234_Stability.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 18, uploaded_by: "" } as SkillFile;
const BYTES = new TextEncoder().encode("%PDF-1.7 synthetic");
const PNG = Buffer.from(pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(7), false)!).toString("base64");

const result = (fields: Record<string, unknown> = {}) => ({
  contract: "docgen-extract" as const,
  version: "1" as const,
  fileName: FILE.name,
  mediaType: "application/pdf" as const,
  pages: 1,
  text: "[[page 1]]\nSynthetic stability text.",
  truncated: false,
  images: [],
  charts: [],
  warnings: [],
  ...fields,
});

function client(answer: (input: ExtractInput) => ReturnType<typeof result> | null) {
  const calls: ExtractInput[] = [];
  const fake: AgentsClient = {
    generate: () => {
      throw new Error("not used");
    },
    extract: async (input) => {
      calls.push(input);
      const value = answer(input);
      return value ? { ok: true, result: value as never } : { ok: false, code: "unavailable" };
    },
  };
  return { fake, calls };
}

describe("extractFile", () => {
  it("asks once with images and rendered pages, and caches the answer under the file's id and size", async () => {
    const objects = new MemoryObjectStore();
    const { fake, calls } = client(() => result());
    expect(await extractFile(objects, fake, "s1", FILE, BYTES)).toMatchObject({ ok: true });
    expect(calls.map((call) => call.options)).toEqual([{ images: true, renderPages: true }]);
    expect(extractCachePath("s1", FILE)).toBe("skills/s1/figures/extract/f1/18-v2.json");
    expect(await extractFile(objects, fake, "s1", FILE, BYTES)).toMatchObject({ ok: true, cached: true });
    expect(calls).toHaveLength(1);
    expect(await cachedExtraction(objects, "s1", FILE)).toMatchObject({ text: result().text });
  });

  it("caches the metadata with the text, and gives it back on a hit", async () => {
    const objects = new MemoryObjectStore();
    const metadata = { title: "XY-1234 Stability", page_count: 1, encrypted: false, form_fields: 0, has_toc: false, toc: [] };
    const { fake, calls } = client(() => result({ version: "1.1", metadata }));
    const first = await extractFile(objects, fake, "s1", FILE, BYTES);
    expect(first.ok && first.result.metadata).toEqual(metadata);
    const second = await extractFile(objects, fake, "s1", FILE, BYTES);
    expect(second).toMatchObject({ ok: true, cached: true });
    expect(second.ok && second.result.metadata).toEqual(metadata);
    expect(calls).toHaveLength(1);
  });

  it("never reads an entry of the first cache version, so a file read before is extracted again", async () => {
    const objects = new MemoryObjectStore();
    const old = "skills/s1/figures/extract/f1/18-v1.json";
    const sha256 = createHash("sha256").update(BYTES).digest("hex");
    await objects.writeText(old, JSON.stringify({ sha256, result: result() }), "application/json");
    expect(await cachedExtraction(objects, "s1", FILE, BYTES)).toBeNull();
    const metadata = { page_count: 1, encrypted: false, form_fields: 0, has_toc: false, toc: [] };
    const { fake, calls } = client(() => result({ version: "1.1", metadata }));
    const outcome = await extractFile(objects, fake, "s1", FILE, BYTES);
    expect(calls).toHaveLength(1);
    expect(outcome.ok && outcome.result.metadata).toEqual(metadata);
  });

  it("makes one call for a PDF with no text layer too, and caches that answer", async () => {
    const objects = new MemoryObjectStore();
    const { fake, calls } = client(() => result({ warnings: ["no_text_layer"], images: [{ page: 1, index: 0, kind: "rendered", mime: "image/png", width: 80, height: 80, bytes: PNG }] }));
    const outcome = await extractFile(objects, fake, "s1", FILE, BYTES);
    expect(calls).toHaveLength(1);
    expect(outcome.ok && outcome.result.images).toHaveLength(1);
    expect((await cachedExtraction(objects, "s1", FILE))?.warnings).toEqual(["no_text_layer"]);
  });

  it("does not cache an answer cut short by the agents' time budget, or a failure", async () => {
    const objects = new MemoryObjectStore();
    await extractFile(objects, client(() => result({ warnings: ["time_budget"] })).fake, "s1", FILE, BYTES);
    await extractFile(objects, client(() => null).fake, "s1", FILE, BYTES);
    expect(await objects.list("skills/s1/figures/extract/")).toEqual([]);
  });

  it("reads no cache entry made for other bytes, and drops the cache with the file's figures", async () => {
    const objects = new MemoryObjectStore();
    await extractFile(objects, client(() => result()).fake, "s1", FILE, BYTES);
    expect(await cachedExtraction(objects, "s1", FILE, new TextEncoder().encode("%PDF-1.7 other"))).toBeNull();
    await deleteFigures(objects, "s1", FILE.id);
    expect(await cachedExtraction(objects, "s1", FILE)).toBeNull();
  });

  it("is unavailable for a client without extraction", async () => {
    const fake = { generate: () => { throw new Error("not used"); } } as unknown as AgentsClient;
    expect(await extractFile(new MemoryObjectStore(), fake, "s1", FILE, BYTES)).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("the extracted text", () => {
  it("is the agents' text as it is, its chart tables not added again", () => {
    const text = "[[page 1]]\nIntro\n[[page 2]]\nChart 1: Assay\nMonth | Assay";
    expect(extractedText({ text })).toBe(text);
  });

  it("is cut, keeping its beginning, before the last page marker that fits", () => {
    const text = ["[[page 1]]", "a".repeat(40), "[[page 2]]", "b".repeat(40), "[[page 3]]", "c".repeat(40)].join("\n");
    expect(cutText(text, 1000)).toEqual({ text, cut: false });
    const cut = cutText(text, 120);
    expect(cut.cut).toBe(true);
    expect(cut.text).toBe(["[[page 1]]", "a".repeat(40), "[[page 2]]", "b".repeat(40)].join("\n"));
  });

  it("is cut at a line break, or hard, when no page marker keeps half", () => {
    expect(cutText(`${"a".repeat(30)}\n${"b".repeat(30)}`, 40)).toEqual({ text: "a".repeat(30), cut: true });
    expect(cutText("x".repeat(50), 20)).toEqual({ text: "x".repeat(20), cut: true });
  });
});

describe("the extracted figures", () => {
  const image = (fields: Record<string, unknown>) => ({ page: 1, index: 0, kind: "raster", mime: "image/png", width: 80, height: 80, bytes: PNG, ...fields });

  it("are the agents' images numbered from 1, small ones dropped, a rendered page keeping its page", () => {
    const found = extractedFigures({
      warnings: [],
      images: [image({ index: 0 }), image({ index: 1, width: 20, height: 20 }), image({ index: 2, page: 3, kind: "rendered" })] as never,
    });
    expect(found.map((item) => [item.index, item.page])).toEqual([[1, undefined], [2, 3]]);
  });

  it("say how many of a scanned PDF's pages are images when not all are, and nothing otherwise", () => {
    const pages = [1, 2].map((page) => image({ page, index: page - 1, kind: "rendered" }));
    expect(scannedPagesShown({ warnings: ["no_text_layer", "renders_capped"], pages: 40, images: pages as never })).toBe(2);
    expect(scannedPagesShown({ warnings: ["no_text_layer"], pages: 3, images: pages as never })).toBe(2);
    expect(scannedPagesShown({ warnings: ["no_text_layer"], pages: 2, images: pages as never })).toBeNull();
    expect(scannedPagesShown({ warnings: ["renders_capped"], pages: 40, images: pages as never })).toBeNull();
  });

  it("are only the rendered pages of a PDF with no text layer", () => {
    const found = extractedFigures({ warnings: ["no_text_layer"], images: [image({ index: 0 }), image({ index: 1, page: 1, kind: "rendered" })] as never });
    expect(found).toHaveLength(1);
    expect(found[0].page).toBe(1);
  });

  it("caption a rendered page by its page, and hide it like any figure from a viewer who may not see its file", () => {
    const block = "![Figure 1 from secret.pdf](/api/skills/s1/files/f1/figures/1)\n\n*Page 2 of [secret.pdf](/api/skills/s1/files/f1)*";
    expect(withVisibleFigures(block, new Set())).toBe("*Figure 1 from a skill document.*");
    expect(withVisibleFigures(block, new Set(["secret.pdf"]))).toBe(block);
  });
});
