import { marked, type Token, type Tokens } from "marked";
import { modelLabel } from "../adapters/models";
import {
  BorderStyle,
  Document,
  Header,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TabStopPosition,
  TabStopType,
  TextRun,
  WidthType,
} from "docx";
import type { DocumentMeta, Skill, Unit } from "@/lib/types";
import { orderUnits } from "./documentHtml";
import { attestation } from "./attestation";
import { buildFooter, type Attestation } from "./attestationFooter";
import { BULLETS, CELL_BORDERS, CELL_MARGINS, HAIRLINE, HEADER_SHADING, houseNumbering, houseStyles, INK, LIST_AFTER, LIST_INDENT, MONO_FONT, MUTED, PARAGRAPH_AFTER, REAL_CONTENT_DXA, realDocumentPage } from "./houseStyle";
import { htmlText, isLineBreak, scriptParts, tableTextSize, tidyMarkup } from "./markup";

// Written in the house style's typography (houseStyle.ts), the test document's too, so the two look the same when the skill has
// no Word template; a skill version with a pinned template is written into it instead (server/render/documentExport.ts).
const AUTHOR_RED = "A43830";
const VALIDATION_AMBER = "A16207";

// ---------------------------------------------------------------------------
// Inline tokens → TextRuns
// ---------------------------------------------------------------------------

interface InlineStyle {
  bold?: boolean;
  italics?: boolean;
  code?: boolean;
  size?: number;
}

function inlineRuns(tokens: Token[] | undefined, style: InlineStyle = {}): TextRun[] {
  if (!tokens) return [];
  const runs: TextRun[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case "strong":
        runs.push(...inlineRuns((t as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case "em":
        runs.push(...inlineRuns((t as Tokens.Em).tokens, { ...style, italics: true }));
        break;
      case "codespan":
        runs.push(...run((t as Tokens.Codespan).text, { ...style, code: true }));
        break;
      case "link": {
        const l = t as Tokens.Link;
        runs.push(...inlineRuns(l.tokens, style));
        break;
      }
      case "br":
        runs.push(new TextRun({ break: 1 }));
        break;
      case "html": {
        // A tag is markup, not text: a line break stays one, any other tag keeps only the text it holds.
        const raw = (t as Tokens.HTML).raw;
        if (isLineBreak(raw)) runs.push(new TextRun({ break: 1 }));
        else if (htmlText(raw).trim()) runs.push(...run(htmlText(raw), style));
        break;
      }
      case "escape":
      case "text": {
        const tt = t as Tokens.Text;
        if (tt.tokens && tt.tokens.length > 0) {
          runs.push(...inlineRuns(tt.tokens, style));
        } else {
          runs.push(...run(tt.text, style));
        }
        break;
      }
      default: {
        const raw = (t as { raw?: string }).raw ?? "";
        if (raw.trim()) runs.push(...run(raw, style));
      }
    }
  }
  return runs;
}

/** One run per stretch of the text, with its subscripts and superscripts (markup.ts) set as such. */
function run(text: string, style: InlineStyle): TextRun[] {
  return scriptParts(decodeEntities(text)).map(
    (part) =>
      new TextRun({
        text: part.text,
        bold: style.bold,
        italics: style.italics,
        font: style.code ? MONO_FONT : undefined,
        size: style.code ? 18 : style.size,
        color: INK,
        subScript: part.script === "sub" || undefined,
        superScript: part.script === "sup" || undefined,
      }),
  );
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

// ---------------------------------------------------------------------------
// Block tokens → docx children
// ---------------------------------------------------------------------------

type DocxBlock = Paragraph | Table;

function blocksFromMarkdown(md: string): DocxBlock[] {
  const out: DocxBlock[] = [];
  let tokens: Token[];
  try {
    tokens = marked.lexer(tidyMarkup(md), { gfm: true });
  } catch {
    return [new Paragraph({ children: run(md, {}) })];
  }

  for (const t of tokens) {
    switch (t.type) {
      case "paragraph":
        out.push(
          new Paragraph({
            children: inlineRuns((t as Tokens.Paragraph).tokens),
            spacing: { after: PARAGRAPH_AFTER },
          })
        );
        break;

      case "table": {
        const tbl = t as Tokens.Table;
        const cols = tbl.header.length || 1;
        const colWidth = Math.floor(REAL_CONTENT_DXA / cols);
        const size = tableTextSize(cols, 22);
        const cell = (tokens: Token[] | undefined, header: boolean) =>
          new TableCell({
            borders: CELL_BORDERS,
            width: { size: colWidth, type: WidthType.DXA },
            shading: header ? HEADER_SHADING : undefined,
            margins: CELL_MARGINS,
            children: [
              new Paragraph({
                children: inlineRuns(tokens, header ? { bold: true, size } : { size }),
              }),
            ],
          });
        out.push(
          new Table({
            // Fixed, so a long cell wraps inside its column instead of widening the table past the page.
            layout: TableLayoutType.FIXED,
            width: { size: REAL_CONTENT_DXA, type: WidthType.DXA },
            columnWidths: new Array(cols).fill(colWidth),
            rows: [
              new TableRow({
                tableHeader: true,
                children: tbl.header.map((h) => cell(h.tokens, true)),
              }),
              ...tbl.rows.map(
                (row) =>
                  new TableRow({ children: row.map((c) => cell(c.tokens, false)) })
              ),
            ],
          })
        );
        // Breathing room after a table (tables ignore paragraph spacing).
        out.push(new Paragraph({ children: [], spacing: { after: 60 } }));
        break;
      }

      case "list": {
        const list = t as Tokens.List;
        list.items.forEach((item, index) => {
          // List items wrap their content in text/paragraph sub-tokens.
          const sub = item.tokens.find(
            (x) => x.type === "text" || x.type === "paragraph"
          ) as Tokens.Text | Tokens.Paragraph | undefined;
          // A numbered item is numbered as text, as the test document numbers it, so each list starts at 1.
          const prefix = list.ordered ? run(`${Number(list.start || 1) + index}. `, {}) : [];
          out.push(
            new Paragraph({
              numbering: list.ordered ? undefined : { reference: BULLETS, level: 0 },
              indent: list.ordered ? LIST_INDENT : undefined,
              children: [...prefix, ...inlineRuns(sub?.tokens ?? item.tokens)],
              spacing: { after: LIST_AFTER },
            })
          );
        });
        break;
      }

      case "blockquote": {
        const bq = t as Tokens.Blockquote;
        for (const inner of bq.tokens) {
          if (inner.type === "paragraph") {
            out.push(
              new Paragraph({
                children: inlineRuns((inner as Tokens.Paragraph).tokens, {
                  italics: true,
                }),
                indent: { left: 360 },
                spacing: { after: 120 },
              })
            );
          }
        }
        break;
      }

      case "heading":
        out.push(
          new Paragraph({
            children: inlineRuns((t as Tokens.Heading).tokens, { bold: true }),
            spacing: { before: 160, after: 100 },
          })
        );
        break;

      case "space":
        break;

      default: {
        const raw = t.type === "html" ? htmlText((t as Tokens.HTML).raw) : ((t as { raw?: string }).raw ?? "");
        if (raw.trim())
          out.push(
            new Paragraph({ children: run(raw.trim(), {}), spacing: { after: 120 } })
          );
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Unit → docx children (heading, status-aware body, citations line)
// ---------------------------------------------------------------------------

function unitBlocks(u: Unit): DocxBlock[] {
  const blocks: DocxBlock[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun(u.heading)],
      spacing: { before: 280, after: 120 },
    }),
  ];

  if (u.status === "NEEDS_AUTHOR") {
    const note = u.note ?? "Content not derivable from the provided sources.";
    blocks.push(
      new Paragraph({
        children: [
          new TextRun({
            text: "NEEDS AUTHOR - ",
            bold: true,
            color: AUTHOR_RED,
            font: MONO_FONT,
            size: 18,
          }),
          new TextRun({ text: note, color: AUTHOR_RED }),
        ],
        border: {
          top: { style: BorderStyle.SINGLE, size: 4, color: AUTHOR_RED, space: 4 },
          bottom: { style: BorderStyle.SINGLE, size: 4, color: AUTHOR_RED, space: 4 },
          left: { style: BorderStyle.SINGLE, size: 4, color: AUTHOR_RED, space: 4 },
          right: { style: BorderStyle.SINGLE, size: 4, color: AUTHOR_RED, space: 4 },
        },
        spacing: { after: 140 },
      })
    );
    return blocks;
  }

  if (u.status === "PENDING") {
    blocks.push(
      new Paragraph({
        children: run("[Section not yet generated]", { italics: true }),
        spacing: { after: 140 },
      })
    );
    return blocks;
  }

  blocks.push(...blocksFromMarkdown(u.contentMd));

  if (u.status === "NEEDS_VALIDATION" && u.note) {
    blocks.push(
      new Paragraph({
        children: [
          new TextRun({
            text: `Needs validation - ${u.note}`,
            color: VALIDATION_AMBER,
            font: MONO_FONT,
            size: 17,
          }),
        ],
        spacing: { after: 100 },
      })
    );
  }

  if (u.citations.length > 0) {
    blocks.push(
      new Paragraph({
        children: [
          new TextRun({
            text:
              "Sources: " +
              u.citations
                .map((c, i) => {
                  const loc = c.locator.startsWith(c.sourceId)
                    ? c.locator
                    : `${c.sourceId} ${c.locator}`;
                  return `[${i + 1}] ${loc}`;
                })
                .join(", "),
            color: MUTED,
            font: MONO_FONT,
            size: 17,
          }),
        ],
        spacing: { after: 140 },
      })
    );
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Whole document
// ---------------------------------------------------------------------------

export async function renderDocumentDocx(args: {
  doc: DocumentMeta;
  skill: Skill;
  units: Unit[];
  // Defaults to the configured attestation; null renders the plain page-number footer.
  attestation?: Attestation | null;
}): Promise<Buffer> {
  const { doc, skill } = args;
  const footer = args.attestation !== undefined ? args.attestation : attestation();
  const units = orderUnits(args.units, skill);

  const children: DocxBlock[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun(skill.title)],
      spacing: { after: 80 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `${doc.id} · skill rev ${doc.skillRev} · generated by ${modelLabel(doc.modelId)}`,
          color: MUTED,
          font: MONO_FONT,
          size: 17,
        }),
      ],
      border: {
        bottom: { style: BorderStyle.SINGLE, size: 4, color: HAIRLINE, space: 6 },
      },
      spacing: { after: 240 },
    }),
    ...units.flatMap(unitBlocks),
  ];

  const docx = new Document({
    styles: houseStyles(),
    numbering: houseNumbering(),
    sections: [
      {
        properties: realDocumentPage(),
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: skill.title,
                    italics: true,
                    color: MUTED,
                    size: 18,
                  }),
                  new TextRun({
                    text: `\t${doc.id} · skill rev ${doc.skillRev}`,
                    color: MUTED,
                    font: MONO_FONT,
                    size: 16,
                  }),
                ],
                tabStops: [
                  { type: TabStopType.RIGHT, position: TabStopPosition.MAX },
                ],
                border: {
                  bottom: {
                    style: BorderStyle.SINGLE,
                    size: 4,
                    color: HAIRLINE,
                    space: 2,
                  },
                },
              }),
            ],
          }),
        },
        footers: { default: buildFooter(footer) },
        children,
      },
    ],
  });

  return Packer.toBuffer(docx);
}
