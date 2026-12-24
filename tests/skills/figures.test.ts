import { strToU8, zipSync, zlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { MAX_DECODED_BYTES, MAX_FIGURES_PER_FILE, OFFICE_MEDIA_BUDGET, deleteFigures, fileFigures, figurePath, figureParts, inflateBounded, pdfFigures, pixelsToPng, placeFigures, runFigures, sectionFigures, unshownCharts } from "@/server/skills/figures";
import { renderSampleDocument, withVisibleSources, type SampleUnit } from "@/lib/sampleRun";
import { CONDUCT_LAYERS } from "@/server/conduct/layers.generated";
import { FORMAT_INSTRUCTIONS } from "@/server/skills/generate";
import { documentFilePath } from "@/server/skills/workspace";
import { parseAttestationImage } from "@/lib/render/attestationFooter";
import { pageHtml } from "@/lib/render/testDocument";
import { SkillFile, SkillRecord } from "@/shared/api/skills";

// A real 80 x 80 grey PNG, built the way a figure is.
const png = (side = 80) => pixelsToPng(side, side, 1, new Uint8Array(side * side).fill(128), false)!;
// The smallest JPEG the checks accept: SOI, a SOF0 with its size, and EOI.
const jpeg = (side = 80) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, side, 0x00, side, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
// A VP8L header whose size the figure check can read. The payload is not a real image.
const webp = (side: number) => {
  const data = new Uint8Array(25);
  for (const [at, text] of [[0, "RIFF"], [8, "WEBP"], [12, "VP8L"]] as const) {
    for (let i = 0; i < text.length; i++) data[at + i] = text.charCodeAt(i);
  }
  data[20] = 0x2f;
  const bits = (side - 1) | ((side - 1) << 14);
  data[21] = bits & 0xff;
  data[22] = (bits >> 8) & 0xff;
  data[23] = (bits >> 16) & 0xff;
  data[24] = (bits >> 24) & 0xff;
  return data;
};

function pdfWith(...streams: { dict: string; body: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [strToU8("%PDF-1.4\n")];
  streams.forEach(({ dict, body }, index) => {
    parts.push(strToU8(`${index + 1} 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n`), body, strToU8("\nendstream\nendobj\n"));
  });
  parts.push(strToU8("%%EOF\n"));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const file = (id: string, name: string) => SkillFile.parse({ id, name, kind: "reference", stage: "creation" });

describe("finding figures", () => {
  it("writes valid PNGs from raw pixels", () => {
    expect(parseAttestationImage(png())).toMatchObject({ type: "png", widthPx: 80, heightPx: 80 });
  });

  it("takes an image file as itself, and skips one too small to be a figure", () => {
    expect(fileFigures("chart.png", png())).toEqual([{ index: 0, mime: "image/png", data: png() }]);
    expect(fileFigures("icon.png", png(16))).toEqual([]);
  });

  it("never inflates a media entry that declares more than a figure may be", () => {
    const docx = zipSync({ "word/media/image1.png": new Uint8Array(1024 * 1024) });
    const view = new DataView(docx.buffer, docx.byteOffset, docx.byteLength);
    // The declared size in the local header (offset 22) and the central directory entry (offset 24 of its record).
    view.setUint32(22, 200 * 1024 * 1024, true);
    for (let at = docx.length - 22; at >= 0; at--) {
      if (view.getUint32(at, true) === 0x02014b50) {
        view.setUint32(at + 24, 200 * 1024 * 1024, true);
        break;
      }
    }
    const before = process.memoryUsage().rss;
    const started = Date.now();
    expect(fileFigures("bomb.docx", docx)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
  });

  it("stops at the per-file figure count and reads .xlsx through the same bounded path", () => {
    const media: Record<string, Uint8Array> = {};
    for (let i = 1; i <= 20; i++) media[`xl/media/image${i}.png`] = png();
    expect(fileFigures("book.xlsx", zipSync(media))).toHaveLength(MAX_FIGURES_PER_FILE);
    const huge = zipSync({ "xl/media/image1.png": new Uint8Array(3 * 1024 * 1024) });
    expect(fileFigures("book.xlsx", huge)).toEqual([]);
  });

  it("counts figures after the small logos are set aside, so a later real figure is still taken", () => {
    const media: Record<string, Uint8Array> = {};
    for (let i = 1; i <= MAX_FIGURES_PER_FILE; i++) media[`word/media/image${i}.png`] = png(16);
    media[`word/media/image${MAX_FIGURES_PER_FILE + 1}.png`] = png();
    expect(fileFigures("report.docx", zipSync(media))).toHaveLength(1);
  });

  it("keeps the media entries that fit a file's budget, rather than dropping them all", () => {
    // Each a real figure padded to about 1.9 MB, so four fit the 8 MB budget and the fifth does not.
    const padded = () => {
      const data = new Uint8Array(1.9 * 1024 * 1024);
      data.set(png());
      return data;
    };
    const media: Record<string, Uint8Array> = {};
    for (let i = 1; i <= 5; i++) media[`ppt/media/image${i}.png`] = padded();
    expect(fileFigures("deck.pptx", zipSync(media))).toHaveLength(Math.floor(OFFICE_MEDIA_BUDGET / padded().length));
  });

  it("takes the images in a Word file's media folder, in order", () => {
    const docx = zipSync({ "word/document.xml": strToU8("<w:document/>"), "word/media/image2.png": png(), "word/media/image10.jpeg": jpeg(), "word/media/logo.png": png(16) });
    expect(fileFigures("report.docx", docx).map((item) => [item.index, item.mime])).toEqual([
      [1, "image/png"],
      [2, "image/jpeg"],
    ]);
  });

  it("takes a PDF's JPEG images and its 8-bit RGB or grey images, and leaves the rest", () => {
    const pixels = new Uint8Array(80 * 80 * 3).fill(200);
    const pdf = pdfWith(
      { dict: "/Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", body: jpeg() },
      { dict: "/Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode", body: zlibSync(pixels) },
      { dict: "/Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /FlateDecode", body: zlibSync(pixels) },
      { dict: "/Type /XObject /Subtype /Form /Filter /FlateDecode", body: zlibSync(strToU8("0 0 m 10 10 l S")) },
    );
    const found = pdfFigures(pdf);
    expect(found.map((item) => item.mime)).toEqual(["image/jpeg", "image/png"]);
    expect(found[0].data).toEqual(jpeg());
    expect(parseAttestationImage(found[1].data)).toMatchObject({ type: "png", widthPx: 80, heightPx: 80 });
  });

  it("reads a PDF image whose length is an indirect reference, including a two-digit object number", () => {
    const body = jpeg();
    const pdf = new Uint8Array([
      ...strToU8("%PDF-1.4\n"),
      ...strToU8("16 0 obj\n<< /Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 16 0 R >>\nstream\n"),
      ...body,
      ...strToU8("\nendstream\nendobj\n%%EOF\n"),
    ]);
    const found = pdfFigures(pdf);
    expect(found).toHaveLength(1);
    expect(found[0].data).toEqual(body);
  });

  it("takes a WebP only when it is large enough to be a figure", () => {
    expect(fileFigures("chart.webp", webp(80))).toEqual([{ index: 0, mime: "image/webp", data: webp(80) }]);
    expect(fileFigures("icon.webp", webp(16))).toEqual([]);
  });
});

describe("a run's figures", () => {
  it("numbers them across the files, saves the extracted ones, and shows the model each one", async () => {
    const objects = new MemoryObjectStore();
    const skill = SkillRecord.parse({ id: "s1" });
    const files = [file("f1", "chart.png"), file("f2", "report.docx")];
    await objects.writeBytes(documentFilePath("s1", "chart.png"), png(), "image/png");
    await objects.writeBytes(documentFilePath("s1", "report.docx"), zipSync({ "word/media/image1.png": png() }), "application/zip");

    const { figures, unshown } = await runFigures(objects, skill, files);
    expect(figures.map((item) => [item.id, item.fileId, item.index])).toEqual([
      ["F1", "f1", 0],
      ["F2", "f2", 1],
    ]);
    expect(unshown).toEqual([]);
    expect(await objects.exists(figurePath("s1", "f2", 1, "image/png"))).toBe(true);
    await deleteFigures(objects, "s1", "f2");
    expect(await objects.exists(figurePath("s1", "f2", 1, "image/png"))).toBe(false);

    const parts = figureParts(figures, files);
    const text = parts.filter((part) => "text" in part).map((part) => (part as { text: string }).text);
    expect(text[0]).toContain("[[FIGURE Fn]]");
    expect(text).toContain("--- Figure F1 is attached document 1 ---");
    expect(text).toContain("--- Figure F2 (from attached document 2) ---");
    expect(parts.filter((part) => "inlineData" in part)).toHaveLength(1);
  });

  it("writes a saved figure again when the run takes a different image at its index", async () => {
    const objects = new MemoryObjectStore();
    const skill = SkillRecord.parse({ id: "s1" });
    const key = figurePath("s1", "f2", 1, "image/png");
    await objects.writeBytes(key, png(96), "image/png");
    await objects.writeBytes(documentFilePath("s1", "report.docx"), zipSync({ "word/media/image1.png": png() }), "application/zip");
    await runFigures(objects, skill, [file("f2", "report.docx")]);
    expect(Buffer.from((await objects.readBytes(key))!).equals(Buffer.from(png()))).toBe(true);
  });

  it("counts an Office file's native charts and drawings, and tells the model to name each one it cannot show", async () => {
    const docx = zipSync({
      "word/media/image1.png": png(),
      "word/media/image2.emf": new Uint8Array(64),
      "word/media/image3.gif": new Uint8Array(64),
      "word/charts/chart1.xml": strToU8("<c:chartSpace/>"),
      "word/charts/chart2.xml": strToU8("<c:chartSpace/>"),
      "word/charts/chartEx1.xml": strToU8("<cx:chartSpace/>"),
      "word/charts/colors1.xml": strToU8("<cs:colorStyle/>"),
      "word/charts/_rels/chart1.xml.rels": strToU8("<Relationships/>"),
    });
    expect(unshownCharts("report.docx", docx)).toBe(5);
    expect(unshownCharts("deck.pptx", zipSync({ "ppt/charts/chart3.xml": strToU8("<c/>") }))).toBe(1);
    expect(unshownCharts("book.xlsx", zipSync({ "xl/charts/chart1.xml": strToU8("<c/>"), "xl/media/image1.wmf": new Uint8Array(8) }))).toBe(2);
    expect(unshownCharts("plain.docx", zipSync({ "word/document.xml": strToU8("<w/>") }))).toBe(0);
    expect(unshownCharts("report.pdf", pdfWith())).toBe(0);
    expect(unshownCharts("broken.docx", new Uint8Array([1, 2, 3]))).toBe(0);

    const objects = new MemoryObjectStore();
    const skill = SkillRecord.parse({ id: "s1" });
    const files = [file("f1", "notes.md"), file("f2", "report.docx")];
    await objects.writeBytes(documentFilePath("s1", "report.docx"), docx, "application/zip");
    const { figures, unshown } = await runFigures(objects, skill, files);
    expect(unshown).toEqual([{ fileId: "f2", count: 5 }]);
    const text = figureParts(figures, files, unshown).filter((part) => "text" in part).map((part) => (part as { text: string }).text);
    expect(text.join("\n")).toContain("Attached document 2 has 5 charts that cannot be shown here");
    expect(text.join("\n")).toContain("[Figure not available: ");

    // With no figure to show, the model is still told about the charts it cannot see.
    const only = figureParts([], files, [{ fileId: "f2", count: 1 }]);
    expect(only).toHaveLength(1);
    expect((only[0] as { text: string }).text).toContain("Attached document 2 has 1 chart that cannot be shown here");
    expect(figureParts([], files, [])).toEqual([]);
  });

  it("still names the charts of a file read after the figure cap is reached", async () => {
    const objects = new MemoryObjectStore();
    const skill = SkillRecord.parse({ id: "s1" });
    const full = (n: number) => {
      const media: Record<string, Uint8Array> = {};
      for (let i = 1; i <= MAX_FIGURES_PER_FILE; i++) media[`word/media/image${i}.png`] = png(80 + n + i);
      return zipSync(media);
    };
    const files = [file("f1", "a.docx"), file("f2", "b.docx"), file("f3", "charts.docx")];
    await objects.writeBytes(documentFilePath("s1", "a.docx"), full(0), "application/zip");
    await objects.writeBytes(documentFilePath("s1", "b.docx"), full(20), "application/zip");
    await objects.writeBytes(documentFilePath("s1", "charts.docx"), zipSync({ "word/charts/chart1.xml": strToU8("<c/>") }), "application/zip");
    const { figures, unshown } = await runFigures(objects, skill, files);
    expect(figures.length).toBe(2 * MAX_FIGURES_PER_FILE);
    expect(unshown).toEqual([{ fileId: "f3", count: 1 }]);
  });

  it("turns each marker into the figure with a link to its source file, and a marker for no figure into a note", () => {
    const figures = [{ id: "F1", fileId: "f2", fileName: "report.docx", index: 1, mime: "image/png" as const, data: png() }];
    const out = placeFigures("## Results\n\nExposure rose.\n\n[[FIGURE F1]]\n\n[[FIGURE F9]]\n\nDone.", "s1", figures);
    expect(out).toBe(
      "## Results\n\nExposure rose.\n\n![Figure 1 from report.docx](/api/skills/s1/files/f2/figures/1)\n\n*Source: [report.docx](/api/skills/s1/files/f2)*\n\n*Figure not available.*\n\nDone.",
    );
  });

  it("places the agents' figures under the sections that ask for them, by source, and leaves the rest for the appendix", () => {
    const unit = (sectionId: string, heading: string, status: SampleUnit["status"] = "FILLED_CITED", sources: string[] = []): SampleUnit => ({
      sectionId, heading, kind: "evidence", status, contentMd: `${heading} text.`, citations: [], note: "", agent: "", sources, sourceNote: "", hash: "", generatedIn: "it01",
    });
    const fig = (id: string, fileId: string, fileName: string) => ({ id, fileId, fileName, index: 1, mime: "image/png" as const, data: png() });
    const figures = [fig("F1", "f1", "study.docx"), fig("F2", "f2", "pk.docx"), fig("F3", "f3", "other.docx")];
    const units = [
      unit("intro", "Introduction"),
      unit("na", "Figures (optional)", "NOT_APPLICABLE"),
      unit("support", "Supportive Figures"),
      unit("pk", "PK Plots", "FILLED_CITED", ["upload:s1:pk.docx"]),
    ];
    const placed = sectionFigures("s1", units, figures);
    expect([...placed.blocks.keys()]).toEqual(["support", "pk"]);
    expect(placed.blocks.get("support")).toContain("/files/f1/figures/1");
    expect(placed.blocks.get("support")).toContain("/files/f3/figures/1");
    expect(placed.blocks.get("pk")).toContain("/files/f2/figures/1");
    expect(placed.rest).toEqual([]);
    expect(sectionFigures("s1", units, figures)).toEqual(placed);

    const output = renderSampleDocument("Doc", units, placed.blocks);
    expect(output).toContain("## Supportive Figures\n\nSupportive Figures text.\n\n![Figure 1 from study.docx](/api/skills/s1/files/f1/figures/1)");
    expect(output).toContain("## Figures (optional)\n\n_Not applicable under the skill's conditions._\n\n## Supportive Figures");

    const none = sectionFigures("s1", [unit("intro", "Introduction"), unit("graphic", "Graphical abstract")], figures);
    expect(none.blocks.size).toBe(0);
    expect(none.rest.map((item) => item.id)).toEqual(["F1", "F2", "F3"]);
  });

  it("tells the model to place each figure under the template's figure headings", () => {
    const figures = [{ id: "F1", fileId: "f2", fileName: "report.docx", index: 1, mime: "image/png" as const, data: png() }];
    const text = (figureParts(figures, [file("f2", "report.docx")])[0] as { text: string }).text;
    expect(text).toMatch(/heading for figures, plots or charts/);
    // The marker is a format instruction in the turn; never drawing a figure is conduct, in the test writer's layer.
    expect(FORMAT_INSTRUCTIONS).toContain("[[FIGURE Fn]]");
    expect(CONDUCT_LAYERS["test-writer"].text).toMatch(/Never draw a chart or an image yourself/);
  });
});

describe("the test document page", () => {
  it("shows a figure and links to a source file, and nothing else", () => {
    const html = pageHtml("![Figure 1](/api/skills/s1/files/f2/figures/1)\n\n[report.docx](/api/skills/s1/files/f2)");
    expect(html).toContain('<img class="doc-figure" src="/api/skills/s1/files/f2/figures/1" alt="Figure 1" loading="lazy">');
    expect(html).toContain('<a href="/api/skills/s1/files/f2" target="_blank" rel="noopener noreferrer">report.docx</a>');
  });

  it("shows a note instead of a broken image when the figure's source file was removed", () => {
    const markdown = "![Figure 1 from report.docx](/api/skills/s1/files/f2/figures/1)\n\n*Source: [report.docx](/api/skills/s1/files/f2)*";
    const kept = pageHtml(markdown, { files: new Set(["f2"]) });
    expect(kept).toContain('<img class="doc-figure"');
    expect(kept).toContain('<a href="/api/skills/s1/files/f2"');

    const removed = pageHtml(markdown, { files: new Set(["f3"]) });
    expect(removed).not.toContain("<img");
    expect(removed).not.toContain("<a ");
    expect(removed).toContain("Figure 1 from report.docx is not available here.");
    expect(removed).toContain("report.docx");
  });

  it("keeps any other link or image as plain text", () => {
    const html = pageHtml("![x](https://evil.example/a.png) [y](javascript:alert(1)) ![z](/api/skills/s1/files/f2) [w](/api/documents/d1)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
    expect(html).toContain("x y z w");
  });

  it("keeps a link or figure with a dot segment, an escape, a backslash or another skill's id as plain text", () => {
    const hrefs = [
      "/api/skills/s1/files/b\\..\\..\\..\\x/figures/1",
      "/api/skills/s1/files/%2e%2e/figures/1",
      "/api/skills/s1/files/../../x/figures/1",
      "/api/skills/other/files/f2/figures/1",
    ];
    for (const href of hrefs) {
      const html = pageHtml(`![Figure](<${href}>)\n\n[source](<${href.replace(/\/figures\/1$/, "")}>)`, { skillId: "s1" });
      expect(html, href).not.toContain("<img");
      expect(html, href).not.toContain("<a ");
    }
  });

  it("captions a figure with its file name as plain text, never as math, formatting or a tag", () => {
    const figures = [{ id: "F1", fileId: "f2", fileName: "AUC $C_{max}$ *draft* <b>x</b>.pdf", index: 1, mime: "image/png" as const, data: png() }];
    const html = pageHtml(placeFigures("[[FIGURE F1]]", "s1", figures), { skillId: "s1", files: new Set(["f2"]) });
    expect(html).toContain('alt="Figure 1 from AUC $C_{max}$ *draft* bx/b.pdf"');
    expect(html).toContain(">AUC $C_{max}$ *draft* bx/b.pdf</a>");
    expect(html).not.toMatch(/<sub>|<sup>|<strong>|<b>|[\uE000-\uE002]/);
  });
});

describe("a creator's figures on a tester's screen", () => {
  it("name no file: each becomes a line about a skill document, and the tester's own figures stay", () => {
    const creator = { id: "F1", fileId: "c1", fileName: "creator-study.docx", index: 1, mime: "image/png" as const, data: png() };
    const own = { id: "F2", fileId: "t1", fileName: "sarah_case.docx", index: 1, mime: "image/png" as const, data: png() };
    const output = placeFigures("Intro\n\n[[FIGURE F1]]\n\n[[FIGURE F2]]", "s1", [creator, own]);
    const seen = withVisibleSources({ output, input_files: [] }, new Set(["sarah_case.docx"]), "s1").output;
    expect(seen).not.toContain("creator-study");
    expect(seen).not.toContain("/files/c1");
    expect(seen).toContain("*Figure 1 from a skill document.*");
    expect(seen).toContain("![Figure 2 from sarah\\_case.docx](/api/skills/s1/files/t1/figures/1)");
  });
});

describe("the limits on reading a PDF", () => {
  it("never inflates an image past its declared size, however far its stream would inflate", () => {
    const bomb = zlibSync(new Uint8Array(64 * 1024 * 1024));
    expect(inflateBounded(bomb, 1024)?.length).toBe(1024);
    const pdf = pdfWith({ dict: "/Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", body: bomb });
    const found = pdfFigures(pdf);
    expect(found).toHaveLength(1);
    expect(parseAttestationImage(found[0].data)).toMatchObject({ widthPx: 80, heightPx: 80 });
  });

  it("does not inflate an image whose declared size is past the limit", () => {
    const side = Math.ceil(Math.sqrt(MAX_DECODED_BYTES / 3)) + 1;
    const pdf = pdfWith({ dict: `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, body: zlibSync(new Uint8Array(16)) });
    expect(pdfFigures(pdf)).toEqual([]);
  });

  it("reads a file of many plain objects in one pass", () => {
    const image = pdfWith({ dict: "/Type /XObject /Subtype /Image /Width 80 /Height 80 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", body: jpeg() });
    const plain = Array.from({ length: 16000 }, (_, i) => `${i + 2} 0 obj\n<< /Type /Annot >>\nendobj\n`).join("");
    const pdf = new Uint8Array([...image, ...strToU8(plain)]);
    const started = performance.now();
    expect(pdfFigures(pdf)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
