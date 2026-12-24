import JSZip from "jszip";
import { Packer } from "docx";
import { describe, expect, it } from "vitest";
import { parseAttestationImage } from "@/lib/render/attestationFooter";
import { figureImages, testDocumentDocx } from "@/lib/render/testDocument";
import { pixelsToPng } from "@/server/skills/figures";

async function documentXml(markdown: string): Promise<{ xml: string; zip: JSZip }> {
  const zip = await JSZip.loadAsync(await Packer.toBuffer(testDocumentDocx(markdown, "Test", [], null)));
  return { xml: await zip.file("word/document.xml")!.async("string"), zip };
}

describe("the test document in Word", () => {
  it("sets a note in italics where the model drew or embedded an image, block or inline", async () => {
    const { xml } = await documentXml('## Figures\n\n<svg width="400"><rect/></svg>\n\nSee <img src="x.png"> here.');
    expect(xml.match(/\[Figure not rendered\]/g)).toHaveLength(2);
    expect(xml).toMatch(/<w:i\/>(?:(?!<\/w:r>).)*\[Figure not rendered\]/);
    expect(xml).toContain("See ");
    expect(xml).not.toContain("svg");
  });
});

describe("a test document's figures in Word", () => {
  // A real 1000 x 500 grey PNG, as a figure is saved.
  const chart = pixelsToPng(1000, 500, 1, new Uint8Array(1000 * 500).fill(128), false)!;
  const figure = "/api/skills/s1/files/f2/figures/1";
  const markdown = `## Supportive Figures\n\n![Figure 1 from report.docx](${figure})\n\n*Source: [report.docx](/api/skills/s1/files/f2)*`;
  const options = { skillId: "s1", files: new Set(["f2"]) };

  it("embeds a figure the page shows, scaled to the page, and keeps its source line", async () => {
    const asked: string[] = [];
    const images = await figureImages(markdown, options, async (href) => {
      asked.push(href);
      return chart;
    });
    expect(asked).toEqual([figure]);
    const zip = await JSZip.loadAsync(await Packer.toBuffer(testDocumentDocx(markdown, "Test", [], null, { options, images })));
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(Object.keys(zip.files).some((name) => /^word\/media\/.+\.png$/.test(name))).toBe(true);
    expect(xml).toContain("<w:drawing>");
    expect(xml).toContain('descr="Figure 1 from report.docx"');
    // 6.5 in wide (624 px, 5943600 EMU), the aspect ratio kept.
    expect(xml).toContain('cx="5943600" cy="2971800"');
    expect(xml).toContain("Source: ");
    expect(xml).toContain("report.docx");
  });

  it("falls back to the figure's alt text when it cannot be read or is not an image Word embeds", async () => {
    for (const fetchBytes of [
      async () => {
        throw new Error("offline");
      },
      async () => null,
      async () => new Uint8Array([1, 2, 3]),
    ]) {
      const images = await figureImages(markdown, options, fetchBytes);
      expect(images.size).toBe(0);
      const zip = await JSZip.loadAsync(await Packer.toBuffer(testDocumentDocx(markdown, "Test", [], null, { options, images })));
      const xml = await zip.file("word/document.xml")!.async("string");
      expect(Object.keys(zip.files).some((name) => name.startsWith("word/media/"))).toBe(false);
      expect(xml).not.toContain("<w:drawing>");
      expect(xml).toContain("Figure 1 from report.docx");
    }
  });

  it("never fetches or shows a figure the page would not: another skill's, or one whose file the viewer cannot open", async () => {
    const asked: string[] = [];
    const fetchBytes = async (href: string) => {
      asked.push(href);
      return chart;
    };
    const hidden = { skillId: "s1", files: new Set(["f9"]) };
    const other = `${markdown}\n\n![Other](/api/skills/s2/files/f2/figures/1)\n\n![Web](https://example.test/a.png)`;
    expect((await figureImages(other, hidden, fetchBytes)).size).toBe(0);
    expect(asked).toEqual([]);
    // Even with the bytes in hand, a figure whose file the viewer cannot open is the page's note.
    const images = new Map([[figure, parseAttestationImage(chart)!]]);
    const zip = await JSZip.loadAsync(await Packer.toBuffer(testDocumentDocx(markdown, "Test", [], null, { options: hidden, images })));
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).not.toContain("<w:drawing>");
    expect(xml).toContain("Figure 1 from report.docx is not available here.");
  });
});
