import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { docxLayout } from "@/server/skills/docxLayout";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(body: string, extra: Record<string, string> = {}): Buffer {
  const styles = `<w:styles ${W}>
    <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
    <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Legend"><w:name w:val="Table Legend"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>
  </w:styles>`;
  const files: Record<string, Uint8Array> = {
    "word/document.xml": strToU8(`<w:document ${W}><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": strToU8(styles),
  };
  for (const [name, xml] of Object.entries(extra)) files[name] = strToU8(xml);
  return Buffer.from(zipSync(files));
}

const p = (text: string, style = "", runProps = "") =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r>${runProps ? `<w:rPr>${runProps}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe("docxLayout", () => {
  it("shows each paragraph whole with its style and font, joining runs a plain-text read splits", () => {
    const body = `${p("SUMMARY", "Heading1")}<w:p><w:r><w:t>Patients </w:t></w:r><w:r><w:t>improved.</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2,3</w:t></w:r></w:p>`;
    const layout = docxLayout(docx(body));
    expect(layout).toContain("[heading 1 · Arial 10pt bold] SUMMARY");
    expect(layout).toContain("[Normal · Arial 10pt] Patients improved.^(2,3)");
  });

  it("marks tables, images, blank paragraphs, endnotes and where captions sit, and summarises them", () => {
    const body = [
      p("Table 1. Demographics"),
      `<w:tbl><w:tr><w:tc>${p("Arm")}</w:tc><w:tc>${p("N")}</w:tc></w:tr><w:tr><w:tc>${p("Placebo")}</w:tc><w:tc>${p("144")}</w:tc></w:tr></w:tbl>`,
      p("FAS: full analysis set.", "Legend"),
      "<w:p/>",
      `<w:p><w:r><w:drawing/></w:r></w:p>`,
      p("Figure 1. Design", ""),
      `<w:p><w:r><w:t>Reported.</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`,
    ].join("");
    const endnotes = `<w:endnotes ${W}><w:endnote w:id="0"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:t>PRODUCTEX Prescribing Information.</w:t></w:r></w:p></w:endnote></w:endnotes>`;
    const layout = docxLayout(docx(body, { "word/endnotes.xml": endnotes }));
    expect(layout).toContain("[TABLE 2x2 · Arial 10pt]\n| Arm | N |\n| Placebo | 144 |\n[END TABLE]");
    expect(layout).toContain("[Table Legend · Arial 8pt] FAS: full analysis set.");
    expect(layout).toContain("[blank paragraph]");
    expect(layout).toContain("[IMAGE]");
    expect(layout).toContain("Reported.[^1]");
    expect(layout).toContain("ENDNOTES\n[^1] PRODUCTEX Prescribing Information.");
    expect(layout).toContain("Tables: 1 (Word tables). Images: 1.");
    expect(layout).toContain('Captions starting "Table n" or "Figure n": 1 placed above their table or figure, 1 below.');
    expect(layout).toContain("Endnotes: 1. Footnotes: 0.");
    expect(layout).toContain("Blank separator paragraphs: 1.");
  });

  describe("a part that opens many elements and closes none", () => {
    const N = 50_000;
    const shapes: Record<string, { body: string; extra?: Record<string, string> }> = {
      "paragraphs in a body": { body: "<w:p>".repeat(N) },
      "text runs in a paragraph": { body: `<w:p>${"<w:r>".repeat(N)}</w:p>` },
      "texts in a run": { body: `<w:p><w:r>${"<w:t>".repeat(N)}</w:r></w:p>` },
      "cells in a row": { body: `<w:tbl><w:tr>${"<w:tc>".repeat(N)}</w:tr></w:tbl>` },
      "rows in a table": { body: `<w:tbl>${"<w:tr>".repeat(N)}</w:tbl>` },
      "styles": { body: p("x"), extra: { "word/styles.xml": `<w:styles ${W}>${'<w:style w:styleId="a">'.repeat(N)}</w:styles>` } },
      "footnotes": { body: p("x"), extra: { "word/footnotes.xml": `<w:footnotes ${W}>${'<w:footnote w:id="1">'.repeat(N)}</w:footnotes>` } },
      "run property lists in a run": { body: `<w:p><w:r>${"<w:rPr>".repeat(N)}<w:t>x</w:t></w:r></w:p>` },
      "paragraph property lists in a paragraph": { body: `<w:p>${"<w:pPr>".repeat(N)}</w:p>` },
      "run property lists in a style": { body: p("x"), extra: { "word/styles.xml": `<w:styles ${W}><w:style w:styleId="a">${"<w:rPr>".repeat(N)}</w:style></w:styles>` } },
      "default run property lists": { body: p("x"), extra: { "word/styles.xml": `<w:styles ${W}>${"<w:rPrDefault>".repeat(N)}</w:styles>` } },
      "bodies": { body: "<w:body>".repeat(N) },
      "pStyle tags with no end in a paragraph property list": { body: `<w:p><w:pPr>${"<w:pStyle ".repeat(N)}</w:pPr></w:p>` },
      "paragraph tags with no end": { body: "<w:p ".repeat(N) },
      "vertAlign tags with no end in a run property list": { body: `<w:p><w:r><w:rPr>${"<w:vertAlign ".repeat(N)}</w:rPr><w:t>x</w:t></w:r></w:p>` },
      "spacing tags with no end in a paragraph property list": { body: `<w:p><w:pPr>${"<w:spacing ".repeat(N)}</w:pPr></w:p>` },
      "texts in an endnote": { body: p("x"), extra: { "word/endnotes.xml": `<w:endnotes ${W}><w:endnote w:id="1">${"<w:t>".repeat(N)}</w:endnote></w:endnotes>` } },
    };
    for (const [name, shape] of Object.entries(shapes)) {
      it(`reads 50,000 unclosed ${name} in under 500 ms`, () => {
        const data = docx(shape.body, shape.extra);
        const started = Date.now();
        docxLayout(data);
        expect(Date.now() - started).toBeLessThan(500);
      });
    }

    it("reads nested tables, an opener inside a table tag, and property lists as before", () => {
      const body = [
        '<w:tbl><w:tr><w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>',
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:spacing w:before="20"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Cal"/><w:b/><w:vertAlign w:val="superscript"/></w:rPr><w:t>Head</w:t></w:r></w:p>',
        '<w:tbl </w:t><w:tbl x</w:tbl><w:p><w:r><w:t>Tail</w:t></w:r></w:p>',
      ].join("");
      const layout = docxLayout(docx(body));
      expect(layout).toContain("[TABLE 1x1 · Arial 10pt]");
      expect(layout).toContain("| Inner |");
      expect(layout).toContain("[heading 1 · Cal 10pt bold] ^(Head)");
      expect(layout.match(/\[TABLE /g)).toHaveLength(2);
    });

    describe("paragraphs around a nested table in a cell", () => {
      const q = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const nested = (text: string) => `<w:tbl><w:tr><w:tc>${q(text)}</w:tc></w:tr></w:tbl>`;

      it("reads a paragraph after a nested table", () => {
        const layout = docxLayout(docx(`<w:tbl><w:tr><w:tc>${q("o1")}${nested("in")}${q("o2")}</w:tc></w:tr></w:tbl>`));
        expect(layout).toContain("| o1 / in / o2 |");
      });

      it("reads two nested tables with paragraphs between and after them, and the cells and rows that follow", () => {
        const cell = `<w:tc>${q("a")}${nested("n1")}${q("b")}${nested("n2")}${q("c")}</w:tc>`;
        const layout = docxLayout(docx(`<w:tbl><w:tr>${cell}<w:tc>${q("side")}</w:tc></w:tr><w:tr><w:tc>${q("next")}</w:tc></w:tr></w:tbl>`));
        expect(layout).toContain("[TABLE 2x2 · Arial 10pt]\n| a / n1 / b / n2 / c | side |\n| next |\n[END TABLE]");
      });

      it("keeps reading after a self-closing row or cell inside a nested table", () => {
        const body = `<w:tbl><w:tr><w:tc>${q("o1")}<w:tbl><w:tr/><w:tr><w:tc>${q("in")}</w:tc><w:tc/></w:tr></w:tbl>${q("o2")}</w:tc></w:tr><w:tr><w:tc>${q("row2")}</w:tc></w:tr></w:tbl>${q("tail")}`;
        const layout = docxLayout(docx(body));
        expect(layout).toContain("[TABLE 2x1 · Arial 10pt]\n| o1 / in / o2 |\n| row2 |\n[END TABLE]");
        expect(layout).toContain("[Normal · Arial 10pt] tail");
      });

      it("ends a table at its own closing tag when a self-closing table sits inside it", () => {
        const layout = docxLayout(docx(`<w:tbl><w:tr><w:tc>${q("a")}<w:tbl/>${q("b")}</w:tc></w:tr></w:tbl>${q("after")}`));
        expect(layout).toContain("[TABLE 1x1 · Arial 10pt]\n| a / b |\n[END TABLE]");
        expect(layout).toContain("[Normal · Arial 10pt] after");
      });

      it("reads past a self-closing table, row or cell at every nesting level", () => {
        const levels: Record<string, string> = {
          "a table in a cell": `${q("a")}<w:tbl/>${q("b")}`,
          "a row in a nested table": `${q("a")}<w:tbl><w:tr/><w:tr><w:tc>${q("n")}</w:tc></w:tr></w:tbl>${q("b")}`,
          "a cell in a nested table": `${q("a")}<w:tbl><w:tr><w:tc/><w:tc>${q("n")}</w:tc></w:tr></w:tbl>${q("b")}`,
          "a table in a nested table": `${q("a")}<w:tbl><w:tr><w:tc><w:tbl/>${q("n")}</w:tc></w:tr></w:tbl>${q("b")}`,
          "a row in a table nested twice": `${q("a")}<w:tbl><w:tr><w:tc><w:tbl><w:tr/><w:tr><w:tc>${q("n")}</w:tc></w:tr></w:tbl>${q("m")}</w:tc></w:tr></w:tbl>${q("b")}`,
          "a cell and a table in a table nested twice": `${q("a")}<w:tbl><w:tr><w:tc><w:tbl><w:tr><w:tc/><w:tc><w:tbl/>${q("n")}</w:tc></w:tr></w:tbl>${q("m")}</w:tc></w:tr></w:tbl>${q("b")}`,
        };
        for (const [name, cell] of Object.entries(levels)) {
          const layout = docxLayout(docx(`<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr><w:tr><w:tc>${q("row2")}</w:tc></w:tr></w:tbl>${q("after")}`));
          const words = layout.slice(layout.indexOf("[TABLE")).split(/[^a-z0-9]+/).filter((word) => /^(?:a|b|n|m|row2|after)$/.test(word));
          expect(words, name).toEqual(expect.arrayContaining(["a", "b", "row2", "after"]));
          expect(layout, name).toContain("| row2 |\n[END TABLE]");
          expect(layout.match(/\[TABLE /g), name).toHaveLength(1);
          expect(layout, name).toContain("[Normal · Arial 10pt] after");
        }
      });

      it("reads a paragraph after a nested table in the last cell of the last row", () => {
        const layout = docxLayout(docx(`<w:tbl><w:tr><w:tc>${q("x")}</w:tc></w:tr><w:tr><w:tc>${q("y")}</w:tc><w:tc>${q("o1")}${nested("in")}${q("o2")}</w:tc></w:tr></w:tbl>${q("after")}`));
        expect(layout).toContain("| y | o1 / in / o2 |\n[END TABLE]");
        expect(layout).toContain("[Normal · Arial 10pt] after");
      });
    });

    it("reads runs, tabs, breaks and note markers as before", () => {
      const body =
        '<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t><w:endnoteReference w:id="2"/><w:footnoteReference w:id="3"/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>D</w:t></w:r></w:p>';
      expect(docxLayout(docx(body))).toContain("[Normal · Arial 10pt] A B / C[^2][fn 3]D");
    });
  });

  it("is empty for a file that is not a Word document", () => {
    expect(docxLayout(Buffer.from("not a zip"))).toBe("");
  });
});
