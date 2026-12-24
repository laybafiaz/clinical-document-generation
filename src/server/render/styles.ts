// What a Word template's word/styles.xml and word/numbering.xml say that the template map needs: each style's name,
// parent, outline level, numbering and the run formatting that marks instruction text, and enough of the numbering
// definitions to give a numbered heading the number Word shows for it ("2.1"). Read-only: nothing here writes
// either part.
import { attribute } from "./xml";

// Run formatting that marks a template's instruction text. `undefined` when the run or style does not say.
export interface RunFlags {
  italic?: boolean;
  coloured?: boolean;
  hidden?: boolean;
  highlight?: boolean;
}

export interface StyleInfo {
  id: string;
  type: string;
  name: string;
  basedOn: string | null;
  isDefault: boolean;
  // w:outlineLvl in the style's paragraph properties, 0 to 9 (9 is body text).
  outline: number | null;
  numId: string | null;
  ilvl: number | null;
  run: RunFlags;
}

export interface Styles {
  byId: Map<string, StyleInfo>;
}

const OFF = new Set(["0", "false", "off"]);

// A toggle property such as <w:i/> or <w:i w:val="0"/>: true, false, or undefined when absent.
function toggle(rPr: string, name: string): boolean | undefined {
  const match = new RegExp(`<w:${name}(\\s[^>]*)?/>`).exec(rPr);
  if (!match) return undefined;
  const value = attribute(match[0], "w:val");
  return value === null || !OFF.has(value.toLowerCase());
}

// Whether a colour reads as a colour rather than black or a grey: a theme accent or hyperlink colour, or a hex
// value whose channels differ by at least a quarter of their range (blue, red, green; not 404040).
function chromatic(rPr: string): boolean | undefined {
  const match = /<w:color\s[^>]*\/>/.exec(rPr);
  if (!match) return undefined;
  const theme = attribute(match[0], "w:themeColor");
  if (theme) return /^(?:accent|hyperlink|followedHyperlink)/i.test(theme);
  const value = (attribute(match[0], "w:val") ?? "").toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(value)) return false;
  const channels = [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16));
  return Math.max(...channels) - Math.min(...channels) >= 64;
}

function highlighted(rPr: string): boolean | undefined {
  const match = /<w:highlight\s[^>]*\/>/.exec(rPr);
  if (!match) return undefined;
  return (attribute(match[0], "w:val") ?? "none") !== "none";
}

// The instruction-marking flags of one w:rPr's XML.
export function runFlags(rPr: string): RunFlags {
  return { italic: toggle(rPr, "i"), coloured: chromatic(rPr), hidden: toggle(rPr, "vanish"), highlight: highlighted(rPr) };
}

// `over` wins wherever it says something.
export function mergeFlags(base: RunFlags, over: RunFlags): RunFlags {
  return {
    italic: over.italic ?? base.italic,
    coloured: over.coloured ?? base.coloured,
    hidden: over.hidden ?? base.hidden,
    highlight: over.highlight ?? base.highlight,
  };
}

const intOrNull = (value: string | null): number | null => (value !== null && /^\d+$/.test(value) ? Number(value) : null);

function valueOf(xml: string, name: string): string | null {
  const match = new RegExp(`<w:${name}\\s[^>]*/?>`).exec(xml);
  return match ? attribute(match[0], "w:val") : null;
}

function styleInfo(xml: string): StyleInfo | null {
  const id = attribute(xml, "w:styleId");
  if (!id) return null;
  const pPr = /<w:pPr\b[\s\S]*?<\/w:pPr>/.exec(xml)?.[0] ?? "";
  const rPr = /<w:rPr\b[\s\S]*?<\/w:rPr>/.exec(xml)?.[0] ?? "";
  const numPr = /<w:numPr\b[\s\S]*?<\/w:numPr>/.exec(pPr)?.[0] ?? "";
  return {
    id,
    type: attribute(xml, "w:type") ?? "paragraph",
    name: valueOf(xml, "name") ?? id,
    basedOn: valueOf(xml, "basedOn"),
    isDefault: ["1", "true", "on"].includes((attribute(xml, "w:default") ?? "").toLowerCase()),
    outline: intOrNull(valueOf(pPr, "outlineLvl")),
    numId: numPr ? valueOf(numPr, "numId") : null,
    ilvl: numPr ? intOrNull(valueOf(numPr, "ilvl")) : null,
    run: runFlags(rPr),
  };
}

export function parseStyles(xml: string): Styles {
  const byId = new Map<string, StyleInfo>();
  for (const match of xml.matchAll(/<w:style\b[^>]*?(?:\/>|>[\s\S]*?<\/w:style>)/g)) {
    const info = styleInfo(match[0]);
    if (info && !byId.has(info.id)) byId.set(info.id, info);
  }
  return { byId };
}

// A style and its ancestors, nearest first, stopping at a loop or after ten.
export function styleChain(styles: Styles, id: string | null): StyleInfo[] {
  const chain: StyleInfo[] = [];
  for (let at = id ? styles.byId.get(id) : undefined; at && chain.length < 10 && !chain.includes(at); at = at.basedOn ? styles.byId.get(at.basedOn) : undefined) {
    chain.push(at);
  }
  return chain;
}

const HEADING_NAME = /^heading\s*([1-9])$/i;
const HEADING_ID = /^Heading([1-9])$/;

// The heading level (1 to 9) a style gives its paragraphs, through its ancestors: a style named "heading N" or with
// the id HeadingN, or one with an outline level. Null for a style that is not a heading.
export function styleHeadingLevel(styles: Styles, id: string | null): number | null {
  const chain = styleChain(styles, id);
  // A paragraph naming a built-in heading style the template does not define is still that heading.
  const builtIn = id && !chain.length ? HEADING_ID.exec(id) : null;
  if (builtIn) return Number(builtIn[1]);
  for (const style of chain) {
    const named = HEADING_NAME.exec(style.name) ?? HEADING_ID.exec(style.id);
    if (named) return Number(named[1]);
    if (style.outline !== null) return style.outline < 9 ? style.outline + 1 : null;
  }
  return null;
}

// The run flags a paragraph or character style gives, through its ancestors.
export function styleFlags(styles: Styles, id: string | null): RunFlags {
  return styleChain(styles, id).reduceRight<RunFlags>((flags, style) => mergeFlags(flags, style.run), {});
}

// The numbering a style gives its paragraphs, through its ancestors.
export function styleNumbering(styles: Styles, id: string | null): { numId: string; ilvl: number | null } | null {
  for (const style of styleChain(styles, id)) if (style.numId) return { numId: style.numId, ilvl: style.ilvl };
  return null;
}

// The id of the first style of `type` whose name is one of `names` (Word's own names, any case), or null.
export function styleNamed(styles: Styles, type: string, names: readonly string[]): string | null {
  const wanted = names.map((name) => name.toLowerCase());
  for (const name of wanted) {
    for (const style of styles.byId.values()) if (style.type === type && style.name.toLowerCase() === name) return style.id;
  }
  return null;
}

export function defaultStyle(styles: Styles, type: string): string | null {
  for (const style of styles.byId.values()) if (style.type === type && style.isDefault) return style.id;
  return null;
}

// --- numbering ------------------------------------------------------------------------------------------------

interface Level {
  start: number;
  format: string;
  text: string;
  style: string | null;
  legal: boolean;
}

export interface Numbering {
  abstracts: Map<string, Map<number, Level>>;
  nums: Map<string, { abstractId: string; starts: Map<number, number> }>;
}

function levels(xml: string): Map<number, Level> {
  const found = new Map<number, Level>();
  for (const match of xml.matchAll(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g)) {
    const ilvl = intOrNull(attribute(match[0], "w:ilvl"));
    if (ilvl === null) continue;
    found.set(ilvl, {
      start: intOrNull(valueOf(match[0], "start")) ?? 1,
      format: valueOf(match[0], "numFmt") ?? "decimal",
      text: valueOf(match[0], "lvlText") ?? "",
      style: valueOf(match[0], "pStyle"),
      legal: toggle(match[0], "isLgl") ?? false,
    });
  }
  return found;
}

function overrides(xml: string): Map<number, number> {
  const starts = new Map<number, number>();
  for (const match of xml.matchAll(/<w:lvlOverride\b[^>]*>[\s\S]*?<\/w:lvlOverride>/g)) {
    const ilvl = intOrNull(attribute(match[0], "w:ilvl"));
    const start = intOrNull(valueOf(match[0], "startOverride"));
    if (ilvl !== null && start !== null) starts.set(ilvl, start);
  }
  return starts;
}

export function parseNumbering(xml: string): Numbering {
  const abstracts = new Map<string, Map<number, Level>>();
  for (const match of xml.matchAll(/<w:abstractNum\b[^>]*>[\s\S]*?<\/w:abstractNum>/g)) {
    const id = attribute(match[0], "w:abstractNumId");
    if (id !== null) abstracts.set(id, levels(match[0]));
  }
  const nums = new Map<string, { abstractId: string; starts: Map<number, number> }>();
  for (const match of xml.matchAll(/<w:num\b[^>]*>[\s\S]*?<\/w:num>/g)) {
    const id = attribute(match[0], "w:numId");
    const abstractId = valueOf(match[0], "abstractNumId");
    if (id !== null && abstractId !== null) nums.set(id, { abstractId, starts: overrides(match[0]) });
  }
  return { abstracts, nums };
}

const ROMAN: [number, string][] = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];

function roman(value: number): string {
  let rest = value;
  let out = "";
  for (const [size, letters] of ROMAN) {
    while (rest >= size) {
      out += letters;
      rest -= size;
    }
  }
  return out;
}

// Word's letter numbering repeats one letter, it does not count in base 26: a … z, aa, bb … zz, aaa (ECMA-376
// ST_NumberFormat upperLetter / lowerLetter: past 26, the letter for the remainder, once more for every 26).
const letter = (value: number): string => String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.floor((value - 1) / 26) + 1);

export function formatNumber(value: number, format: string): string {
  if (value < 1 && format !== "decimal" && format !== "decimalZero") return String(value);
  switch (format) {
    case "decimalZero":
      return value < 10 ? `0${value}` : String(value);
    case "upperLetter":
      return letter(value).toUpperCase();
    case "lowerLetter":
      return letter(value);
    case "upperRoman":
      return roman(value).toUpperCase();
    case "lowerRoman":
      return roman(value);
    case "none":
      return "";
    default:
      return String(value);
  }
}

// Counts numbered paragraphs in document order and gives each the number text Word shows. Counters are kept per
// abstract numbering definition, as Word continues a list across the w:num instances that share one; a level
// restarts when a lower level advances.
export class NumberingCounter {
  private readonly counts = new Map<string, number[]>();

  constructor(private readonly numbering: Numbering) {}

  // The level a style's numbering uses when the paragraph names none: the level linked to that style, else 0.
  levelFor(numId: string, styleId: string | null): number {
    const levelsOf = this.levelsOf(numId);
    for (const [ilvl, level] of levelsOf ?? []) if (styleId && level.style === styleId) return ilvl;
    return 0;
  }

  next(numId: string, ilvl: number): string {
    const num = this.numbering.nums.get(numId);
    const levelsOf = this.levelsOf(numId);
    const level = levelsOf?.get(ilvl);
    if (!num || !levelsOf || !level) return "";
    const counts = this.counts.get(num.abstractId) ?? [];
    const startOf = (at: number) => num.starts.get(at) ?? levelsOf.get(at)?.start ?? 1;
    counts[ilvl] = counts[ilvl] === undefined ? startOf(ilvl) : counts[ilvl] + 1;
    counts.length = ilvl + 1;
    this.counts.set(num.abstractId, counts);
    if (level.format === "bullet") return "";
    return level.text.replace(/%([1-9])/g, (_whole, digit: string) => {
      const at = Number(digit) - 1;
      const format = level.legal ? "decimal" : (levelsOf.get(at)?.format ?? "decimal");
      return formatNumber(counts[at] ?? startOf(at), format);
    });
  }

  private levelsOf(numId: string): Map<number, Level> | undefined {
    const num = this.numbering.nums.get(numId);
    return num ? this.numbering.abstracts.get(num.abstractId) : undefined;
  }
}

