// The template map a template-faithful Word export writes into (server/render/templateMap.ts): headings as anchors
// with their numbers, every block classified, the template's own style ids, and the cache per stored file.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { formatNumber } from "@/server/render/styles";
import { mapTemplate, mapTemplateParts, normalHeading, templateMapFor, templateMapPath, TEMPLATE_MAP_VERSION, type TemplateMap } from "@/server/render/templateMap";
import { wellFormed, wellFormedProblem } from "@/server/render/xml";
import { BARE_STYLES, CSR, CSR_BODY, heading, p, templateDocx, templateParts } from "./templateFixtures";

const csr = (): TemplateMap => mapTemplateParts(templateParts(CSR_BODY))!;
const kinds = (map: TemplateMap) => map.blocks.map((block) => block.kind);

describe("a template's headings", () => {
  it("are anchors in order, with their level, style and the number Word shows", () => {
    const map = csr();
    expect(map.anchors.map((anchor) => [anchor.number, anchor.text, anchor.level, anchor.styleId])).toEqual([
      ["1.", "Introduction", 1, "Heading1"],
      ["2.", "Study Design", 1, "Heading1"],
      ["2.1", "Study Population", 2, "Heading2"],
      ["3.", "Safety", 1, "Heading1"],
      ["4.", "Conclusions", 1, "Heading1"],
      ["5.", "Appendix", 1, "Heading1"],
    ]);
  });

  it("own the blocks up to the next heading, and range to the next heading at their level or above", () => {
    const map = csr();
    const design = map.anchors[1];
    expect([design.block, design.end, design.rangeEnd]).toEqual([5, 8, 11]);
    const population = map.anchors[2];
    expect([population.block, population.end, population.rangeEnd]).toEqual([8, 11, 11]);
  });

  it("are found by an outline level on the style or the paragraph, and not by a TOC heading", () => {
    const map = mapTemplateParts(
      templateParts([p("SectionHead", "Purpose"), p("BodyText", "Text."), p(null, "Scope", "", '<w:outlineLvl w:val="1"/>'), p("TOCHeading", "Contents")]),
    )!;
    expect(map.anchors.map((anchor) => [anchor.text, anchor.level])).toEqual([
      ["Purpose", 1],
      ["Scope", 2],
    ]);
  });

  it("keep a number typed into the heading's text when it has no numbering", () => {
    const map = mapTemplateParts(templateParts([p("SectionHead", "4.2 Analysis Populations")], { styles: undefined }))!;
    expect(map.anchors[0]).toMatchObject({ number: "4.2", text: "4.2 Analysis Populations", key: "analysis-populations" });
  });

  it("are matched by text without numbering, case or punctuation", () => {
    expect(normalHeading("2.1 Study Population")).toBe("study-population");
    expect(normalHeading("STUDY POPULATION:")).toBe("study-population");
    expect(normalHeading("III. Results &amp; Discussion")).toBe("results-discussion");
    expect(normalHeading("A. Background")).toBe("background");
    expect(normalHeading("  ")).toBe("");
  });
});

describe("a template's blocks", () => {
  it("are classified as heading, instruction, boilerplate, placeholder, table or body", () => {
    expect(kinds(csr())).toEqual([
      "boilerplate", // the title, before the first heading
      "instruction", // italic "Instructions: ..."
      "heading",
      "instruction", // the Guidance style: italic and blue
      "placeholder", // [Insert the introduction]
      "heading",
      "boilerplate", // fixed wording ("must never change")
      "placeholder", // a content control showing its placeholder
      "heading",
      "table",
      "body", // prose in a section with no placeholder or instruction
      "heading",
      "instruction", // starts with "Guidance"
      "heading",
      "placeholder", // an inline content control showing its placeholder
      "heading",
      "placeholder",
    ]);
  });

  it("keep their spans in document.xml and a table's first row", () => {
    const map = csr();
    const xml = new TextDecoder().decode(templateParts(CSR_BODY)["word/document.xml"]);
    expect(xml.slice(map.blocks[2].start, map.blocks[2].end)).toBe(CSR.introduction);
    expect(xml.slice(map.blocks[9].start, map.blocks[9].end)).toBe(CSR.populationTable);
    expect(map.blocks[9].text).toBe("Subject Age band");
    expect(xml.slice(map.bodyEnd)).toMatch(/^<w:sectPr>/);
  });

  it("treat prose as fixed where the section marks where content goes, and as body where it does not", () => {
    const marked = mapTemplateParts(templateParts([heading(1, "Scope"), p("BodyText", "Fixed scope text."), p("BodyText", "[Insert the scope]")]))!;
    expect(kinds(marked)).toEqual(["heading", "boilerplate", "placeholder"]);
    const plain = mapTemplateParts(templateParts([heading(1, "Scope"), p("BodyText", "Example scope text."), p("BodyText", "")]))!;
    expect(kinds(plain)).toEqual(["heading", "body", "body"]);
  });

  it("read a paragraph as an instruction by its formatting only when all of its text has it", () => {
    const map = mapTemplateParts(
      templateParts([
        heading(1, "Scope"),
        p("BodyText", "Hidden note.", "<w:vanish/>"),
        p("BodyText", "Highlighted note.", '<w:highlight w:val="yellow"/>'),
        p("BodyText", "Grey is not a colour.", '<w:color w:val="404040"/>'),
        `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Partly italic</w:t></w:r><w:r><w:t xml:space="preserve"> text.</w:t></w:r></w:p>`,
        p("Guidance", "Not italic after all.", '<w:i w:val="0"/><w:color w:val="000000"/>'),
      ]),
    )!;
    expect(kinds(map)).toEqual(["heading", "instruction", "instruction", "boilerplate", "boilerplate", "boilerplate"]);
  });

  it("keep a paragraph with a drawing, a field or a section break as the template's layout", () => {
    const map = mapTemplateParts(
      templateParts([
        heading(1, "Scope"),
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
        '<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:pPr></w:p>',
        "<w:bookmarkStart w:id=\"0\" w:name=\"scope\"/>",
      ]),
    )!;
    expect(kinds(map)).toEqual(["heading", "boilerplate", "boilerplate", "boilerplate"]);
  });

  it("read a content control as a document part, a placeholder or an instruction", () => {
    const control = (sdtPr: string, text: string) => `<w:sdt><w:sdtPr>${sdtPr}</w:sdtPr><w:sdtContent>${p(null, text)}</w:sdtContent></w:sdt>`;
    const map = mapTemplateParts(
      templateParts([
        control('<w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj>', "Contents"),
        heading(1, "Scope"),
        control("<w:id w:val=\"1\"/>", ""),
        control("<w:id w:val=\"2\"/>", "Type the scope of the study."),
        control("<w:id w:val=\"3\"/>", "").replace(p(null, ""), heading(2, "Inside a control")),
      ]),
    )!;
    expect(kinds(map)).toEqual(["boilerplate", "heading", "placeholder", "instruction", "boilerplate"]);
    expect(map.anchors).toHaveLength(1);
  });
});

describe("a template's styles", () => {
  it("are the template's own ids for body text, lists, tables, captions and headings", () => {
    expect(csr().styles).toEqual({
      body: "BodyText",
      bullet: "ListBullet",
      number: "ListNumber",
      table: "TableGrid",
      caption: "Caption",
      heading1: "Heading1",
      heading2: "Heading2",
      defined: { bullet: true, number: true, table: true, caption: true },
    });
  });

  it("never take a list style for body text, even where the text under the headings is mostly list items", () => {
    const item = (text: string) => p("ListNumber", text);
    const map = mapTemplateParts(
      templateParts([heading(1, "Responsibilities"), item("The sponsor approves."), item("The investigator signs."), item("The monitor checks."), p("BodyText", "[Insert]")]),
    )!;
    expect(kinds(map)).toEqual(["heading", "boilerplate", "boilerplate", "boilerplate", "placeholder"]);
    expect(map.styles.body).toBe("Normal");
    // Numbered directly rather than by style counts as a list item too.
    const direct = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>';
    const numbered = mapTemplateParts(templateParts([heading(1, "Scope"), p("BodyText", "One.", "", direct), p("BodyText", "Two.", "", direct), p("BodyText", "[Insert]")]))!;
    expect(numbered.styles.body).toBe("Normal");
  });

  it("fall back to Word's names, marked as not defined, when the template has none", () => {
    const map = mapTemplateParts(templateParts([heading(1, "Scope"), p(null, "Text.")], { styles: BARE_STYLES }))!;
    expect(map.styles).toMatchObject({ body: "Normal", bullet: "ListBullet", number: "ListNumber", table: "TableGrid", caption: "Caption", heading2: "Heading2" });
    expect(map.styles.defined).toEqual({ bullet: false, number: false, table: false, caption: false });
  });

  it("give the width a figure may take from the page less its margins", () => {
    expect(csr().contentWidthPx).toBe(624);
  });
});

describe("reading a template file", () => {
  it("maps a template with an empty body to no blocks", () => {
    expect(mapTemplateParts(templateParts([]))).toMatchObject({ blocks: [], anchors: [], styles: { body: "Normal" } });
  });

  it("is null for bytes that are not a Word document", () => {
    expect(mapTemplate(strToU8("not a zip"))).toBeNull();
    expect(mapTemplate(templateDocx(CSR_BODY))?.anchors).toHaveLength(6);
  });

  it("is null for a zip whose document part is not well-formed XML", () => {
    const parts = { ...templateParts(CSR_BODY), "word/document.xml": strToU8('<w:document xmlns:w="x"><w:body><w:p></w:body></w:document>') };
    expect(mapTemplateParts(parts)).toBeNull();
    expect(mapTemplate(zipSync(parts))).toBeNull();
  });

  it("caches the map beside the file's extraction and reads it back only for the same bytes", async () => {
    const objects = new MemoryObjectStore();
    const data = templateDocx(CSR_BODY);
    const file = { id: "f9", size: data.byteLength };
    const parts = templateParts(CSR_BODY);
    const first = await templateMapFor(objects, "s1", file, parts, data);
    const key = templateMapPath("s1", file);
    expect(key).toBe(`skills/s1/figures/extract/f9/template-map-${data.byteLength}-v${TEMPLATE_MAP_VERSION}.json`);
    const stored = JSON.parse((await objects.readText(key))!);
    expect(stored.map).toEqual(first);
    // A cached entry is used as it is for the same bytes...
    await objects.writeText(key, JSON.stringify({ ...stored, map: { ...stored.map, contentWidthPx: 1 } }), "application/json");
    expect((await templateMapFor(objects, "s1", file, parts, data))?.contentWidthPx).toBe(1);
    // ...and never for other bytes of the same size and id.
    const other = templateDocx([heading(1, "Other")]);
    const reread = await templateMapFor(objects, "s1", file, templateParts([heading(1, "Other")]), other);
    expect(reread?.anchors.map((anchor) => anchor.text)).toEqual(["Other"]);
  });
});

describe("numbering and XML", () => {
  it("letters numbers past Z as Word does, repeating the letter (ECMA-376 ST_NumberFormat upperLetter)", () => {
    expect([26, 27, 28, 52, 53].map((value) => formatNumber(value, "upperLetter"))).toEqual(["Z", "AA", "BB", "ZZ", "AAA"]);
    expect([26, 27, 28, 52, 53].map((value) => formatNumber(value, "lowerLetter"))).toEqual(["z", "aa", "bb", "zz", "aaa"]);
  });

  it("formats numbers as Word does", () => {
    expect([formatNumber(4, "upperRoman"), formatNumber(9, "lowerRoman"), formatNumber(28, "upperLetter"), formatNumber(3, "decimalZero"), formatNumber(2, "none")]).toEqual([
      "IV",
      "ix",
      "BB",
      "03",
      "",
    ]);
  });

  it("checks that a part is well formed", () => {
    expect(wellFormed('<?xml version="1.0"?><a x="1"><b/>t &amp; u<!-- c --></a>')).toBe(true);
    expect(wellFormedProblem("<a><b></a></b>")).not.toBe("");
    expect(wellFormedProblem("<a>&nbsp;</a>")).toMatch(/stray/);
    expect(wellFormedProblem("<a></a><b/>")).toMatch(/root/);
    expect(wellFormedProblem('<a x="1>')).not.toBe("");
    expect(wellFormedProblem("<a>")).toMatch(/never closed/);
  });
});
