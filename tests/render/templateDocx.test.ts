// A test document written into the skill's own Word template (server/render/templateDocx.ts), on synthetic
// templates: numbered headings, heading styles, content controls, a table under a heading, headers and footers,
// an instruction-only template and fixed boilerplate.
import { describe, expect, it } from "vitest";
import { REASON_TEXT } from "@/lib/decisions";
import { parseAttestationImage } from "@/lib/render/attestationFooter";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { pixelsToPng } from "@/server/skills/figures";
import { NOT_IN_TEMPLATE, renderTemplateDocx, type TemplateRenderOptions, type TemplateSection } from "@/server/render/templateDocx";
import { mapTemplateParts } from "@/server/render/templateMap";
import { children, contentSpan, findElement, wellFormedProblem } from "@/server/render/xml";
import { CSR, CSR_BODY, FOOTER, heading, p, templateParts, type TemplateOptions } from "./templateFixtures";

const decoder = new TextDecoder();

const section = (sectionId: string, heading: string, status: TemplateSection["status"], contentMd: string, note = "", after?: string): TemplateSection => ({
  sectionId,
  heading,
  status,
  contentMd,
  note,
  ...(after ? { after } : {}),
});

const SECTIONS: TemplateSection[] = [
  section(
    "introduction",
    "Introduction",
    "FILLED_CITED",
    "The AUC<sub>24</sub> rose with dose (Report A §2).\n\n- First point\n- Second point\n\n1. Step one\n2. Step two\n\n| Dose | AUC |\n| --- | --- |\n| 10 mg | 5 & 6 |",
  ),
  section("study-design", "Study Design", "FILLED_CITED", "Randomised, **double-blind** design."),
  section(
    "study-population",
    "Study Population",
    "NEEDS_AUTHOR",
    "[placeholder: awaiting age band from the person creating this document]",
    "Input 'age_band' was not provided. It is entered by a person and never looked up.",
  ),
  section("safety", "Safety", "NOT_APPLICABLE", "", "Only for phase 3 studies."),
  section("conclusions", "Conclusions", "NOT_GENERATED", ""),
  section("pharmacokinetics", "Pharmacokinetics", "FILLED_CITED", "Exposure rose with dose."),
];

function render(body: string[], sections: TemplateSection[], options: TemplateRenderOptions = {}, template: TemplateOptions = {}) {
  const parts = templateParts(body, template);
  const map = mapTemplateParts(parts)!;
  const result = renderTemplateDocx(parts, map, sections, options);
  const written = unzipBounded(result.data)!;
  const xml = decoder.decode(written["word/document.xml"]);
  return { parts, result, written, xml };
}

// The body's top-level blocks of a written document.xml, as XML.
function blocks(xml: string): string[] {
  const body = findElement(xml, "w:body")!;
  const { from, to } = contentSpan(xml, body);
  return children(xml, from, to)
    .filter((element) => element.name !== "w:sectPr")
    .map((element) => xml.slice(element.start, element.end));
}

const textOf = (block: string) => [...block.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((match) => match[1]).join("");
const indexOf = (all: string[], text: string) => all.findIndex((block) => textOf(block).includes(text));

describe("a test document in the skill's template", () => {
  it("keeps every part but document.xml byte for byte", () => {
    const { parts, written } = render(CSR_BODY, SECTIONS);
    expect(Object.keys(written).sort()).toEqual(Object.keys(parts).sort());
    for (const name of Object.keys(parts)) {
      if (name === "word/document.xml") continue;
      expect(written[name], name).toEqual(parts[name]);
    }
  });

  it("keeps every heading byte for byte, in order, with its style and numbering", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    const headings = [CSR.introduction, CSR.design, CSR.population, CSR.safety, CSR.conclusions, CSR.appendix];
    const at = headings.map((item) => xml.indexOf(item));
    expect(at.every((position) => position > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("keeps the boilerplate, the template's own table and the content before the first heading", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    expect(xml).toContain(CSR.title);
    expect(xml).toContain(CSR.designFixed);
    expect(xml).toContain(CSR.populationTable);
    expect(xml.endsWith("</w:body></w:document>")).toBe(true);
    expect(xml).toContain("<w:sectPr><w:headerReference");
  });

  it("removes every instruction paragraph by default, and keeps them when asked", () => {
    const removed = render(CSR_BODY, SECTIONS).xml;
    for (const instruction of [CSR.preambleInstruction, CSR.introductionGuidance, CSR.safetyGuidance]) expect(removed).not.toContain(instruction);
    expect(removed).not.toContain("Describe the background");
    const kept = render(CSR_BODY, SECTIONS, { instructionText: "keep" }).xml;
    for (const instruction of [CSR.preambleInstruction, CSR.introductionGuidance, CSR.safetyGuidance]) expect(kept).toContain(instruction);
  });

  it("writes each section's content under its heading in place of the placeholders and body text", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    const all = blocks(xml);
    const intro = indexOf(all, "Introduction");
    const design = indexOf(all, "Study Design");
    expect(indexOf(all, "The AUC")).toBe(intro + 1);
    expect(indexOf(all, "double-blind")).toBeGreaterThan(design);
    for (const gone of ["[Insert the introduction]", "Click or tap here", "Example population text", "Enter the conclusions."]) expect(xml).not.toContain(gone);
  });

  it("removes the placeholders under a heading no section matches when instructions are removed, and keeps them otherwise", () => {
    const removed = render(CSR_BODY, SECTIONS).xml;
    expect(removed).toContain(CSR.appendix);
    expect(removed).not.toContain(CSR.appendixPlaceholder);
    expect(removed).not.toContain("[Insert the appendix]");
    expect(render(CSR_BODY, SECTIONS, { instructionText: "keep" }).xml).toContain(CSR.appendixPlaceholder);
    // A placeholder before the first heading (a cover page) is kept either way.
    expect(render([p("BodyText", "[Study title]"), heading(1, "Scope")], []).xml).toContain("[Study title]");
  });

  it("writes content in the template's own styles, with subscripts, lists and tables", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    const all = blocks(xml);
    expect(all[indexOf(all, "The AUC")]).toContain('<w:pStyle w:val="BodyText"/>');
    expect(xml).toMatch(/<w:vertAlign w:val="subscript"\/><\/w:rPr><w:t xml:space="preserve">24<\/w:t>/);
    expect(all[indexOf(all, "First point")]).toContain('<w:pStyle w:val="ListBullet"/>');
    const step = all[indexOf(all, "Step two")];
    expect(step).toContain('<w:pStyle w:val="ListNumber"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>');
    expect(textOf(step)).toBe("2. Step two");
    const table = all.find((block) => block.startsWith("<w:tbl>") && block.includes("Dose"))!;
    expect(table).toContain('<w:tblStyle w:val="TableGrid"/>');
    expect(table).toContain("<w:tblHeader/>");
    expect(table).toContain("5 &amp; 6");
    expect(table).not.toContain("<w:tblBorders>");
    expect(xml).toContain("<w:b/></w:rPr><w:t xml:space=\"preserve\">double-blind</w:t>");
  });

  it("highlights a section left for an author, with the reason after it", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    const all = blocks(xml);
    const placeholder = all[indexOf(all, "awaiting age band")];
    expect(placeholder).toContain('<w:highlight w:val="yellow"/>');
    const reason = all[indexOf(all, REASON_TEXT.missing_input)];
    expect(reason).toContain('<w:highlight w:val="yellow"/>');
    expect(all.indexOf(reason)).toBe(all.indexOf(placeholder) + 1);
  });

  it("writes one line for a section not applicable, and a highlighted line for one not generated", () => {
    const { xml } = render(CSR_BODY, SECTIONS);
    const all = blocks(xml);
    expect(all[indexOf(all, "Safety") + 1]).toContain("Not applicable: Only for phase 3 studies.");
    const notGenerated = all[indexOf(all, "Conclusions") + 1];
    expect(textOf(notGenerated)).toBe("Not generated in this run.");
    expect(notGenerated).toContain('<w:highlight w:val="yellow"/>');
  });

  it("writes a section that matches no heading after the last one, under the template's own heading styles", () => {
    const { xml, result } = render(CSR_BODY, SECTIONS);
    const all = blocks(xml);
    const trailing = indexOf(all, NOT_IN_TEMPLATE);
    expect(trailing).toBeGreaterThan(indexOf(all, "Appendix"));
    // In the template's heading styles, without taking a number of the template's sections ("6.", "6.1").
    const unnumbered = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>';
    expect(all[trailing]).toContain(`<w:pStyle w:val="Heading1"/>${unnumbered}`);
    expect(all[trailing + 1]).toContain(`<w:pStyle w:val="Heading2"/>${unnumbered}`);
    expect(textOf(all[trailing + 1])).toBe("Pharmacokinetics");
    expect(textOf(all[trailing + 2])).toBe("Exposure rose with dose.");
    expect(result.unmatchedSections).toEqual([{ sectionId: "pharmacokinetics", heading: "Pharmacokinetics" }]);
    expect(result.unmatchedHeadings).toEqual(["5. Appendix"]);
    expect(result.matched.map((item) => item.anchor)).toEqual(["1. Introduction", "2. Study Design", "2.1 Study Population", "3. Safety", "4. Conclusions"]);
  });

  it("is well formed in every part and opens with the same unzip", () => {
    const { written } = render(CSR_BODY, SECTIONS, { attestation: { text: "Produced by the validated document system." } });
    for (const [name, data] of Object.entries(written)) {
      if (/\.(?:xml|rels)$/.test(name)) expect(wellFormedProblem(decoder.decode(data)), name).toBe("");
    }
  });

  it("escapes every character XML reserves and drops those it forbids", () => {
    const { xml } = render([heading(1, "Scope")], [section("scope", "Scope", "FILLED_CITED", 'Ratio < 1 & "two" > \u0007 \'three\'')]);
    expect(xml).toContain("Ratio &lt; 1 &amp; &quot;two&quot; &gt;  &apos;three&apos;");
    expect(wellFormedProblem(xml)).toBe("");
  });
});

describe("other templates", () => {
  it("writes into a template of headings and instructions only, after the instructions when they are kept", () => {
    const body = [heading(1, "Purpose"), p("Guidance", "Describe the purpose."), heading(1, "Scope"), p(null, "Instruction: state the scope.")];
    const sections = [section("purpose", "Purpose", "FILLED_CITED", "The purpose text."), section("scope", "Scope", "FILLED_CITED", "The scope text.")];
    const removed = blocks(render(body, sections).xml).map(textOf);
    expect(removed).toEqual(["Purpose", "The purpose text.", "Scope", "The scope text."]);
    const kept = blocks(render(body, sections, { instructionText: "keep" }).xml).map(textOf);
    expect(kept).toEqual(["Purpose", "Describe the purpose.", "The purpose text.", "Scope", "Instruction: state the scope.", "The scope text."]);
  });

  it("writes content in body text, not in the list style of a template whose sections hold a numbered list", () => {
    const body = [heading(1, "Responsibilities"), p("ListNumber", "The sponsor approves."), p("ListNumber", "The investigator signs."), p("ListNumber", "The monitor checks."), p("BodyText", "[Insert]")];
    const { xml } = render(body, [section("responsibilities", "Responsibilities", "FILLED_CITED", "Each party signs.\n\n| Role | Task |\n| --- | --- |\n| Sponsor | Approve |")]);
    const all = blocks(xml);
    expect(all[indexOf(all, "Each party signs.")]).toContain('<w:pStyle w:val="Normal"/>');
    const table = all.find((block) => block.startsWith("<w:tbl>"))!;
    expect(table).not.toContain("ListNumber");
    // The template's own list stays as it is.
    expect(all.filter((block) => block.includes('<w:pStyle w:val="ListNumber"/>'))).toHaveLength(3);
  });

  it("matches a heading with its number typed into the text", () => {
    const { xml, result } = render([p("SectionHead", "1. Purpose"), p("BodyText", "")], [section("purpose", "Purpose", "FILLED_CITED", "The purpose text.")]);
    expect(result.unmatchedSections).toEqual([]);
    expect(result.matched.map((item) => item.anchor)).toEqual(["1. Purpose"]);
    expect(blocks(xml).map(textOf)).toEqual(["1. Purpose", "The purpose text."]);
  });

  it("writes every section after the content of a template with no headings", () => {
    const { xml } = render([p(null, "Cover page")], [section("scope", "Scope", "FILLED_CITED", "The scope text.")]);
    expect(blocks(xml).map(textOf)).toEqual(["Cover page", NOT_IN_TEMPLATE, "Scope", "The scope text."]);
  });

  it("draws lists and tables by hand when the template has no list or table styles", () => {
    const { xml } = render([heading(1, "Scope")], [section("scope", "Scope", "FILLED_CITED", "- One\n\n1. First\n\n| A |\n| --- |\n| b |")], {}, { styles: undefined });
    expect(xml).toContain("ListBullet");
    const bare = render([heading(1, "Scope")], [section("scope", "Scope", "FILLED_CITED", "- One\n\n| A |\n| --- |\n| b |")], {}, {
      styles: '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>',
    }).xml;
    expect(textOf(blocks(bare).find((block) => block.includes("One"))!)).toBe("• One");
    expect(bare).toContain('<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">Scope</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Normal"/>');
    expect(bare).toContain("<w:tblBorders>");
  });
});

describe("figures in the template", () => {
  const chart = parseAttestationImage(pixelsToPng(1000, 500, 1, new Uint8Array(1000 * 500).fill(128), false)!)!;
  const href = "/api/skills/s1/files/f2/figures/1";
  const after = `![Figure 1 from study.docx](${href})\n\n*Source: [study.docx](/api/skills/s1/files/f2)*`;
  const figures = [section("figures", "Supportive Figures", "FILLED_CITED", "See the figure.", "", after)];
  const body = [heading(1, "Supportive Figures"), p("BodyText", "[Insert figures]")];

  it("embeds a figure under its section as a media part, scaled to the text width, with its caption", () => {
    const { written, xml, parts } = render(body, figures, { figures: new Map([[href, { image: chart }]]) });
    expect(written["word/media/docgen-figure-1.png"]).toEqual(chart.data);
    const rels = decoder.decode(written["word/_rels/document.xml.rels"]);
    expect(rels).toContain('<Relationship Id="rIdDocGen1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/docgen-figure-1.png"/>');
    expect(decoder.decode(written["[Content_Types].xml"])).toContain('<Default Extension="png" ContentType="image/png"/>');
    expect(xml).toContain('r:embed="rIdDocGen1"');
    expect(xml).toContain('cx="5943600" cy="2971800"');
    const all = blocks(xml);
    const caption = all[indexOf(all, "Source: ")];
    expect(caption).toContain('<w:pStyle w:val="Caption"/>');
    expect(all.indexOf(caption)).toBeGreaterThan(indexOf(all, "See the figure."));
    // The styles, numbering and the rest stay as they were.
    expect(written["word/styles.xml"]).toEqual(parts["word/styles.xml"]);
  });

  it("names a figure the viewer may not see, and shows the alt text of one that could not be read", () => {
    const hidden = render(body, figures, { figures: new Map([[href, { hidden: true as const }]]) });
    expect(hidden.xml).toContain("Figure 1 from study.docx is not available here.");
    expect(Object.keys(hidden.written).some((name) => name.startsWith("word/media/"))).toBe(false);
    const unread = render(body, figures);
    expect(unread.xml).toContain("Figure 1 from study.docx");
    expect(unread.xml).not.toContain("<w:drawing>");
  });

  it("names a hidden figure by its label in place of its alt text, so no file name is shown", () => {
    const { xml } = render(body, figures, { figures: new Map([[href, { hidden: true as const, label: "A figure" }]]) });
    expect(xml).toContain("A figure is not available here.");
    expect(xml).not.toContain("Figure 1 from study.docx is not available");
  });

  it("writes the figures no section asks for under a Figures heading after the sections", () => {
    const { xml } = render([heading(1, "Scope")], [section("scope", "Scope", "FILLED_CITED", "Text.")], { appendix: after, figures: new Map([[href, { image: chart }]]) });
    const all = blocks(xml);
    const at = indexOf(all, "Figures");
    expect(all[at]).toContain('<w:pStyle w:val="Heading1"/>');
    expect(all[at + 1]).toContain("<w:drawing>");
  });
});

describe("the attestation footer in the template", () => {
  const image = parseAttestationImage(pixelsToPng(100, 40, 1, new Uint8Array(100 * 40).fill(30), false)!)!;
  const attestation = { text: "Produced by the validated document system.", image };

  it("is added to the end of each footer the template has, keeping what the footer holds", () => {
    const { written } = render(CSR_BODY, SECTIONS, { attestation });
    const footer = decoder.decode(written["word/footer1.xml"]);
    expect(footer.startsWith(FOOTER.slice(0, FOOTER.lastIndexOf("</w:ftr>")))).toBe(true);
    expect(footer).toContain("Produced by the validated document system.");
    expect(footer).toContain('r:embed="rIdDocGen1"');
    expect(decoder.decode(written["word/_rels/footer1.xml.rels"])).toContain('Target="media/docgen-figure-1.png"');
    expect(written["word/header1.xml"]).toBeDefined();
  });

  it("is a new footer with the page number when the template has none, referenced from every section", () => {
    const body = [heading(1, "Scope"), p(null, "Body", "", '<w:sectPr><w:pgSz w:w="15840" w:h="12240"/></w:sectPr>'), heading(1, "Results")];
    const { written, xml } = render(body, [], { attestation: { text: "Produced by the validated document system." } }, { noFooter: true });
    const footer = decoder.decode(written["word/footer-docgen-1.xml"]);
    expect(footer).toContain("Produced by the validated document system.");
    expect(footer).toContain("<w:instrText xml:space=\"preserve\"> PAGE </w:instrText>");
    expect(xml.match(/<w:footerReference w:type="default"[^>]*r:id="rIdDocGen1"\/>/g)).toHaveLength(2);
    expect(decoder.decode(written["[Content_Types].xml"])).toContain('<Override PartName="/word/footer-docgen-1.xml"');
    expect(decoder.decode(written["word/_rels/document.xml.rels"])).toContain('Target="footer-docgen-1.xml"');
  });

  it("closes a self-closing section properties element around the new footer's reference", () => {
    for (const sectPr of ["<w:sectPr/>", '<w:sectPr w:rsidR="00A1B2C3" w:rsidSect="00A1B2C3" />']) {
      const body = [heading(1, "Scope"), p(null, "Body", "", "<w:sectPr/>"), heading(1, "Results")];
      const { written, xml, result } = render(body, [section("scope", "Scope", "FILLED_CITED", "Text.")], {}, { noFooter: true, sectPr });
      expect(result.data.length).toBeGreaterThan(0);
      expect(wellFormedProblem(xml), sectPr).toBe("");
      expect(xml.match(/<w:sectPr\b[^>]*>(?:<w:footerReference[^>]*\/>)<\/w:sectPr>/g), sectPr).toHaveLength(2);
      expect(written["word/footer-docgen-1.xml"]).toBeDefined();
    }
  });

  it("leaves the template's footers as they are when no attestation is configured", () => {
    const { written, parts } = render(CSR_BODY, SECTIONS, { attestation: null });
    expect(written["word/footer1.xml"]).toEqual(parts["word/footer1.xml"]);
    expect(written["word/_rels/footer1.xml.rels"]).toBeUndefined();
  });
});
