// Synthetic Word templates for the template map and template export tests, built part by part so every construct
// under test is exactly what Word writes for it. Invented content only.
import { strToU8, zipSync } from "fflate";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// --- body builders ----------------------------------------------------------------------------------------------

export const run = (text: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

export const p = (style: string | null, text: string, rPr = "", pPr = "") =>
  `<w:p w14:paraId="00000001" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${pPr}</w:pPr>${text ? run(text, rPr) : ""}</w:p>`;

export const heading = (level: number, text: string) => p(`Heading${level}`, text);

// A block content control showing its placeholder text.
export const placeholderControl = (text: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="101"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${p(null, text, '<w:rStyle w:val="PlaceholderText"/>')}</w:sdtContent></w:sdt>`;

// A paragraph whose only text is an inline content control showing its placeholder.
export const inlineControl = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:sdt><w:sdtPr><w:id w:val="102"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt></w:p>`;

export const table = (rows: string[][]) =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${rows[0].map(() => '<w:gridCol w:w="4000"/>').join("")}</w:tblGrid>${rows
    .map((cells) => `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(null, cell)}</w:tc>`).join("")}</w:tr>`)
    .join("")}</w:tbl>`;

export const SECT_PR =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:footerReference w:type="default" r:id="rId5"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
export const SECT_PR_NO_FOOTER = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

export const documentXml = (body: string[], sectPr = SECT_PR) => `${DECLARATION}<w:document ${W}><w:body>${body.join("")}${sectPr}</w:body></w:document>`;

// --- the other parts --------------------------------------------------------------------------------------------

const style = (type: string, id: string, name: string, inner = "", extra = "") => `<w:style w:type="${type}" w:styleId="${id}"${extra}><w:name w:val="${name}"/>${inner}</w:style>`;

export const STYLES = `${DECLARATION}<w:styles ${W}>${[
  style("paragraph", "Normal", "Normal", "", ' w:default="1"'),
  style("paragraph", "Title", "Title", '<w:basedOn w:val="Normal"/>'),
  style("paragraph", "Heading1", "heading 1", '<w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr>'),
  style("paragraph", "Heading2", "heading 2", '<w:basedOn w:val="Heading1"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="1"/></w:pPr>'),
  style("paragraph", "SectionHead", "Section Head", '<w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr>'),
  style("paragraph", "TOCHeading", "TOC Heading", '<w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr>'),
  style("paragraph", "BodyText", "Body Text", '<w:basedOn w:val="Normal"/>'),
  style("paragraph", "Guidance", "Guidance", '<w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="0070C0"/></w:rPr>'),
  style("paragraph", "ListBullet", "List Bullet", '<w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr>'),
  style("paragraph", "ListNumber", "List Number", '<w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr>'),
  style("paragraph", "Caption", "caption", '<w:basedOn w:val="Normal"/>'),
  style("character", "PlaceholderText", "Placeholder Text", '<w:rPr><w:color w:val="808080"/></w:rPr>'),
  style("table", "TableGrid", "Table Grid"),
].join("")}</w:styles>`;

// Styles with none of the list, table or caption styles, and headings by name only.
export const BARE_STYLES = `${DECLARATION}<w:styles ${W}>${[
  style("paragraph", "Normal", "Normal", "", ' w:default="1"'),
  style("paragraph", "Heading1", "heading 1", '<w:basedOn w:val="Normal"/>'),
  style("paragraph", "Heading2", "heading 2", '<w:basedOn w:val="Normal"/>'),
].join("")}</w:styles>`;

const level = (ilvl: number, format: string, text: string, styleId = "") =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${styleId ? `<w:pStyle w:val="${styleId}"/>` : ""}<w:lvlText w:val="${text}"/></w:lvl>`;

export const NUMBERING = `${DECLARATION}<w:numbering ${W}>${[
  `<w:abstractNum w:abstractNumId="0">${level(0, "decimal", "%1.", "Heading1")}${level(1, "decimal", "%1.%2", "Heading2")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="1">${level(0, "bullet", "•")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="2">${level(0, "decimal", "%1.")}</w:abstractNum>`,
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
  '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>',
  '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>',
].join("")}</w:numbering>`;

export const HEADER = `${DECLARATION}<w:hdr ${W}>${p(null, "Protocol XY-0001 Clinical Study Report")}</w:hdr>`;
export const FOOTER = `${DECLARATION}<w:ftr ${W}>${p(null, "Company Confidential")}</w:ftr>`;
const SETTINGS = `${DECLARATION}<w:settings ${W}><w:defaultTabStop w:val="720"/></w:settings>`;
const THEME = `${DECLARATION}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements/></a:theme>`;

const CONTENT_TYPES = (footer: boolean) =>
  `${DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
  '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
  '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
  (footer
    ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    : "") +
  "</Types>";

const PACKAGE_RELS = `${DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;

const DOCUMENT_RELS = (footer: boolean) =>
  `${DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[
    rel("rId1", "styles", "styles.xml"),
    rel("rId2", "numbering", "numbering.xml"),
    rel("rId3", "settings", "settings.xml"),
    ...(footer ? [rel("rId4", "header", "header1.xml"), rel("rId5", "footer", "footer1.xml")] : []),
    rel("rId6", "theme", "theme/theme1.xml"),
  ].join("")}</Relationships>`;

export interface TemplateOptions {
  styles?: string;
  // Without a header and footer (and the body's sectPr then references none).
  noFooter?: boolean;
  // The body's final section properties, in place of the default.
  sectPr?: string;
}

// The parts of a template with this body, as a zip would hold them.
export function templateParts(body: string[], options: TemplateOptions = {}): Record<string, Uint8Array> {
  const footer = !options.noFooter;
  return {
    "[Content_Types].xml": strToU8(CONTENT_TYPES(footer)),
    "_rels/.rels": strToU8(PACKAGE_RELS),
    "word/document.xml": strToU8(documentXml(body, options.sectPr ?? (footer ? SECT_PR : SECT_PR_NO_FOOTER))),
    "word/_rels/document.xml.rels": strToU8(DOCUMENT_RELS(footer)),
    "word/styles.xml": strToU8(options.styles ?? STYLES),
    "word/numbering.xml": strToU8(NUMBERING),
    "word/settings.xml": strToU8(SETTINGS),
    "word/theme/theme1.xml": strToU8(THEME),
    ...(footer ? { "word/header1.xml": strToU8(HEADER), "word/footer1.xml": strToU8(FOOTER) } : {}),
  };
}

export const templateDocx = (body: string[], options: TemplateOptions = {}): Uint8Array => zipSync(templateParts(body, options));

// --- the clinical study report template the tests share ------------------------------------------------------------

export const CSR = {
  title: p("Title", "Clinical Study Report Template"),
  preambleInstruction: p(null, "Instructions: delete this page before issue.", "<w:i/>"),
  introduction: heading(1, "Introduction"),
  introductionGuidance: p("Guidance", "Describe the background of the study and its rationale."),
  introductionPlaceholder: p("BodyText", "[Insert the introduction]"),
  design: heading(1, "Study Design"),
  designFixed: p("BodyText", "This paragraph must never change: the design follows protocol XY-0001."),
  designControl: placeholderControl("Click or tap here to enter text."),
  population: heading(2, "Study Population"),
  populationTable: table([
    ["Subject", "Age band"],
    ["", ""],
  ]),
  populationBody: p("BodyText", "Example population text from the template."),
  safety: heading(1, "Safety"),
  safetyGuidance: p("BodyText", "Guidance: list every adverse event by preferred term."),
  conclusions: heading(1, "Conclusions"),
  conclusionsControl: inlineControl("Enter the conclusions."),
  appendix: heading(1, "Appendix"),
  appendixPlaceholder: p("BodyText", "[Insert the appendix]"),
};

export const CSR_BODY = [
  CSR.title,
  CSR.preambleInstruction,
  CSR.introduction,
  CSR.introductionGuidance,
  CSR.introductionPlaceholder,
  CSR.design,
  CSR.designFixed,
  CSR.designControl,
  CSR.population,
  CSR.populationTable,
  CSR.populationBody,
  CSR.safety,
  CSR.safetyGuidance,
  CSR.conclusions,
  CSR.conclusionsControl,
  CSR.appendix,
  CSR.appendixPlaceholder,
];
