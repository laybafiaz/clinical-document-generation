// The one house style of DocGen's Word files when a skill has no Word template: the test document (testDocument.ts)
// and the real document (documentDocx.ts) share its typography, so they look the same. A skill with a template is
// written into the template instead (server/render/templateDocx.ts).
//
// DECIDED (director, 11 Oct 2026): the shared typography is the real document's (Arial 11 pt in ink, its heading
// styles, hairline tables with a shaded header row, the same lists). Neither page changes: both are A4, the test
// document with 1-inch margins (the Word default size it always had) and the real document with 2 cm margins.
import { AlignmentType, BorderStyle, LevelFormat, ShadingType, type IParagraphStyleOptions } from "docx";

export const FONT = "Arial";
export const MONO_FONT = "IBM Plex Mono";
// Half-points: 11 pt.
export const BODY_SIZE = 22;
export const INK = "16232E";
export const MUTED = "5C6B7A";
export const HAIRLINE = "D8DEE4";
export const HEADER_FILL = "EEF3F7";

// The test document's page: A4 with 1-inch margins, in twentieths of a point, as it has always been written. Its
// tables and figures keep the text width they have always had (6.5 inches), unchanged here.
export const PAGE = { width: 11906, height: 16838, margin: 1440 } as const;
export const CONTENT_DXA = 12240 - 2 * 1440;
// The real document's page: A4, 2 cm margins.
export const REAL_PAGE = { width: 11906, height: 16838, margin: 1134 } as const;
export const REAL_CONTENT_DXA = REAL_PAGE.width - 2 * REAL_PAGE.margin;

// Space after a paragraph and a list item.
export const PARAGRAPH_AFTER = 140;
export const LIST_AFTER = 60;
// A list item's indent, with its bullet or number hanging.
export const LIST_INDENT = { left: 540, hanging: 270 } as const;

// A table's cell border, and its header row's shading.
export const CELL_BORDER = { style: BorderStyle.SINGLE, size: 2, color: HAIRLINE } as const;
export const CELL_BORDERS = { top: CELL_BORDER, bottom: CELL_BORDER, left: CELL_BORDER, right: CELL_BORDER } as const;
export const HEADER_SHADING = { fill: HEADER_FILL, type: ShadingType.CLEAR } as const;
export const CELL_MARGINS = { top: 60, bottom: 60, left: 100, right: 100 } as const;

export const BULLETS = "docgen-bullets";

const heading = (id: string, name: string, size: number, outlineLevel: number, before: number): IParagraphStyleOptions => ({
  id,
  name,
  basedOn: "Normal",
  next: "Normal",
  quickFormat: true,
  run: { size, bold: true, font: FONT, color: INK },
  paragraph: { spacing: { before, after: 120 }, outlineLevel },
});

// The document's styles: the default run, the title and three heading levels.
export function houseStyles() {
  return {
    default: { document: { run: { font: FONT, size: BODY_SIZE, color: INK } } },
    paragraphStyles: [
      { ...heading("Title", "Title", 36, 0, 0), paragraph: { spacing: { before: 0, after: 160 } } },
      heading("Heading1", "Heading 1", 32, 0, 0),
      heading("Heading2", "Heading 2", 26, 1, 280),
      heading("Heading3", "Heading 3", 23, 2, 200),
    ],
  };
}

// The bullet list's numbering. A numbered item is numbered as text ("1. "), so each list starts at 1.
export function houseNumbering() {
  return {
    config: [
      {
        reference: BULLETS,
        levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: LIST_INDENT } } }],
      },
    ],
  };
}

const pageOf = (page: { width: number; height: number; margin: number }) => ({
  page: { size: { width: page.width, height: page.height }, margin: { top: page.margin, right: page.margin, bottom: page.margin, left: page.margin } },
});

// The page of every section of a test document, and of a real one.
export const housePage = () => pageOf(PAGE);
export const realDocumentPage = () => pageOf(REAL_PAGE);
