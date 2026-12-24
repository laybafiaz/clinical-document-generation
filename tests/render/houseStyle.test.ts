// One house style for the two Word exports without a template (lib/render/houseStyle.ts): the test document
// (testDocument.ts) and the real document (documentDocx.ts) have the same fonts, heading styles, tables and lists,
// and each keeps its own page. Synthetic content only.
import JSZip from "jszip";
import { Packer } from "docx";
import { describe, expect, it } from "vitest";
import { renderDocumentDocx } from "@/lib/render/documentDocx";
import { BULLETS, CONTENT_DXA, FONT, HAIRLINE, HEADER_FILL, PAGE, REAL_CONTENT_DXA, REAL_PAGE } from "@/lib/render/houseStyle";
import { testDocumentDocx } from "@/lib/render/testDocument";
import type { DocumentMeta, Skill, Unit } from "@/lib/types";
import { wellFormedProblem } from "@/server/render/xml";

const MARKDOWN = "## Results\n\nExposure rose with dose.\n\n- First point\n- Second point\n\n1. Step one\n2. Step two\n\n| Dose | AUC |\n| --- | --- |\n| 10 mg | 5 |";

const skill: Skill = { id: "csr", version: "1.0", title: "CSR Writer", sections: [{ id: "results", heading: "Results" } as Skill["sections"][number]], raw: "" };
const doc: DocumentMeta = { id: "doc-XY-0001", skillId: "csr", skillRev: "1.0", sourceIds: [], modelId: "mock", createdAt: "2026-10-11T10:00:00.000Z" };
const unit: Unit = {
  id: "doc-XY-0001:results",
  docId: "doc-XY-0001",
  sectionId: "results",
  heading: "Results",
  contentMd: MARKDOWN.replace("## Results\n\n", ""),
  citations: [],
  confidence: 1,
  status: "FILLED_CITED",
  modelId: "mock",
  skillRev: "1.0",
  version: 1,
  updatedAt: "",
};

async function partsOf(data: Uint8Array | Buffer) {
  const zip = await JSZip.loadAsync(data);
  const read = async (name: string) => (await zip.file(name)?.async("string")) ?? "";
  return { document: await read("word/document.xml"), styles: await read("word/styles.xml"), numbering: await read("word/numbering.xml") };
}

const exports = async () => ({
  test: await partsOf(await Packer.toBuffer(testDocumentDocx(MARKDOWN, "CSR Writer", [], null))),
  real: await partsOf(await renderDocumentDocx({ doc, skill, units: [unit], attestation: null })),
});

const pageOf = (xml: string) => /<w:pgSz [^>]*>/.exec(xml)?.[0].match(/w:(?:w|h)="\d+"/g);
const marginOf = (xml: string) => /<w:pgMar [^>]*>/.exec(xml)?.[0].match(/w:(?:top|right|bottom|left)="\d+"/g);
// A style's definition in styles.xml, without the rsid noise docx writes.
const styleOf = (xml: string, id: string) => new RegExp(`<w:style [^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`).exec(xml)?.[0];

describe("the house style of the two Word exports", () => {
  it("keeps both pages as they were: A4, the test document with 1-inch margins, the real one with 2 cm", async () => {
    const { test, real } = await exports();
    expect(pageOf(test.document)).toEqual([`w:w="11906"`, `w:h="16838"`]);
    expect(PAGE).toMatchObject({ width: 11906, height: 16838 });
    expect(marginOf(test.document)).toEqual([`w:top="1440"`, `w:right="1440"`, `w:bottom="1440"`, `w:left="1440"`]);
    expect(pageOf(real.document)).toEqual([`w:w="${REAL_PAGE.width}"`, `w:h="${REAL_PAGE.height}"`]);
    expect(marginOf(real.document)).toEqual([`w:top="1134"`, `w:right="1134"`, `w:bottom="1134"`, `w:left="1134"`]);
    expect([CONTENT_DXA, REAL_CONTENT_DXA]).toEqual([9360, 9638]);
  });

  it("gives both the same default font and the same heading styles", async () => {
    const { test, real } = await exports();
    for (const parts of [test, real]) expect(parts.styles).toContain(`w:ascii="${FONT}"`);
    for (const id of ["Heading1", "Heading2"]) {
      expect(styleOf(test.styles, id), id).toBeDefined();
      expect(styleOf(real.styles, id), id).toEqual(styleOf(test.styles, id));
    }
  });

  it("draws tables the same way: hairline borders and a shaded header row, as wide as each page's text", async () => {
    const { test, real } = await exports();
    for (const parts of [test, real]) {
      expect(parts.document).toContain(`w:color="${HAIRLINE}"`);
      expect(parts.document).toContain(`w:fill="${HEADER_FILL}"`);
    }
    expect(test.document).toContain(`<w:tblW w:type="dxa" w:w="${CONTENT_DXA}"/>`);
    expect(real.document).toContain(`<w:tblW w:type="dxa" w:w="${REAL_CONTENT_DXA}"/>`);
  });

  it("lists the same way: bullets from one numbering, numbered items numbered as text so each list starts at 1", async () => {
    const { test, real } = await exports();
    for (const parts of [test, real]) {
      expect(parts.numbering).toContain('w:val="bullet"');
      expect(parts.document).toContain("1. ");
      expect(parts.document).toContain("2. ");
      expect(parts.numbering).not.toContain('w:val="decimal"');
    }
    expect(BULLETS).toBe("docgen-bullets");
  });

  it("writes parts that re-parse", async () => {
    const { test, real } = await exports();
    for (const parts of [test, real]) for (const xml of [parts.document, parts.styles, parts.numbering]) expect(wellFormedProblem(xml)).toBe("");
  });
});
