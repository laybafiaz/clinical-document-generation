// Reads an approved output template the way the Cowork workshop does: every
// numbered section, every table, and every sentence that must never change.
// Filenames do not matter for selection - the file kind "template" does.
import { extname } from "node:path";
import type { ObjectStore } from "../data/gcs";
import { creatorFiles, documentBytes } from "../skills/workspace";
import { docxDocumentXml, fileText, unescapeXml } from "./sources";
import type { SkillFile, SkillRecord } from "../../shared/api/skills";

const NUMBERED = /^(\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,80})/gm;
const TOP = /^(\d+)\.0\s+([A-Z][^\n]{2,80})/gm;
const HASH_LINE = /^#{1,3}\s+(.+)$/gm;
const SKIP_NAMES = new Set(["contents", "table of contents", "version", "last update", "effective date"]);
const FIXED =
  /(?:never (?:change|rewrite|delete|invent)|must never|fixed wording|mandatory text|do not (?:rewrite|delete|invent)|bracketed placeholder)/i;
const HARD_CODED_FIXED = /should not be deviated|must be approved|sap process control|name global process owner|exceptions must be approved/i;
const QUOTED = /"([^"]{12,180})"|'([^']{12,180})'/g;
const TABLE_LINES = [
  /^table\b[^\n]{0,60}/i,
  /^(?:\d+\.0\s+)?risk\s*&\s*controls[^\n]{0,40}/i,
  /^risk\s+control\s+frequency[^\n]{0,40}/i,
  /^role\s+responsibility[^\n]{0,40}/i,
  /^version\s+author\s+date[^\n]{0,40}/i,
];
const TBL_BLOCK = /<w:tbl\b[\s\S]*?<\/w:tbl>/g;
const W_T = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;

// A template section: `name` is the heading text, `content` is the
// section's number/position ("1", "2.1", ...), named to match this
// codebase's other {name, content} section shapes.
export interface TemplateSection {
  name: string;
  content: string;
}

export interface TemplateOutline {
  filename: string;
  sections: TemplateSection[];
  tables: string[];
  fixedWording: string[];
  complete: boolean;
}

const EMPTY_OUTLINE: TemplateOutline = { filename: "", sections: [], tables: [], fixedWording: [], complete: false };

export function templateFiles(skill: SkillRecord): SkillFile[] {
  const own = creatorFiles(skill);
  const preferred = own.filter((item) => item.kind === "template" && item.name);
  if (preferred.length) return preferred;
  return own.filter((item) => item.name).slice(0, 1);
}

export async function inspectTemplate(objects: ObjectStore, skill: SkillRecord): Promise<TemplateOutline> {
  const files = templateFiles(skill);
  if (!files.length) return EMPTY_OUTLINE;
  const outlines: TemplateOutline[] = [];
  for (const item of [...files].reverse()) {
    outlines.push(await outlineFor(objects, skill, item));
  }
  const complete = outlines.filter((item) => item.complete);
  return complete.length ? complete[0] : outlines[0];
}

async function outlineFor(objects: ObjectStore, skill: SkillRecord, item: SkillFile): Promise<TemplateOutline> {
  const name = item.name || "";
  const data = await documentBytes(objects, skill.id, name);
  const text = data === null ? "" : fileText(name, data);
  const isDocx = extname(name).toLowerCase() === ".docx";
  const tables = isDocx ? await tablesFromDocx(objects, skill, item) : tablesFromText(text);
  const sections = sectionsOf(text);
  return { filename: name, sections, tables, fixedWording: fixedWording(text), complete: sections.length > 0 };
}

export function sectionsOf(text: string): TemplateSection[] {
  const top = collect(TOP, text);
  if (top.length >= 3) return top;
  const found = collect(NUMBERED, text);
  if (found.length) return found;
  const headingFound: TemplateSection[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(HASH_LINE)) {
    const name = cleanName(headingText(match[1]));
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    headingFound.push({ name, content: String(headingFound.length + 1) });
  }
  return headingFound;
}

function collect(regex: RegExp, text: string): TemplateSection[] {
  const found: TemplateSection[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(regex)) {
    const name = cleanName(match[2]);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    found.push({ name, content: match[1].replace(/\.+$/, "") });
  }
  return found;
}

function headingText(raw: string): string {
  const marker = raw.indexOf("{#");
  const title = (marker !== -1 ? raw.slice(0, marker) : raw).trim();
  const spaceIdx = title.indexOf(" ");
  if (spaceIdx === -1) return title;
  const first = title.slice(0, spaceIdx);
  if (isNumberedPrefix(first)) return title.slice(spaceIdx + 1).trim();
  return title;
}

function isNumberedPrefix(token: string): boolean {
  if (!token || !/^\d/.test(token)) return false;
  const stripped = token.replace(/\./g, "");
  return stripped.length > 0 && /^\d+$/.test(stripped);
}

function cleanName(raw: string): string {
  const collapsed = raw.split(/\s+/).filter(Boolean).join(" ");
  const dropped = dropTrailingPage(collapsed);
  const name = stripSpaceDot(dropped);
  if (name.length < 3 || SKIP_NAMES.has(name.toLowerCase())) return "";
  if (name.includes(":") && name.length > 48) return "";
  return name;
}

function stripSpaceDot(value: string): string {
  return value.replace(/^[ .]+/, "").replace(/[ .]+$/, "");
}

function dropTrailingPage(name: string): string {
  const trimmed = name.replace(/\s+$/, "");
  const end = trimmed.length;
  let digits = end;
  while (digits > 0 && /\d/.test(trimmed[digits - 1])) digits -= 1;
  if (digits === end) return name;
  let dots = digits;
  while (dots > 0 && (trimmed[dots - 1] === "." || trimmed[dots - 1] === "…")) dots -= 1;
  if (dots === digits) return name;
  return trimmed.slice(0, dots).replace(/\s+$/, "");
}

export function fixedWording(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(QUOTED)) {
    const phrase = (match[1] ?? match[2] ?? "").trim();
    if (phrase && !found.includes(phrase)) found.push(phrase);
  }
  for (const line of text.split(/\r\n|\r|\n/)) {
    const cleaned = line.replace(/^[•o-]\s*/, "").trim();
    if (!cleaned || found.includes(cleaned)) continue;
    if (FIXED.test(cleaned) || HARD_CODED_FIXED.test(cleaned)) found.push(cleaned.slice(0, 180));
  }
  return found.slice(0, 20);
}

async function tablesFromDocx(objects: ObjectStore, skill: SkillRecord, item: SkillFile): Promise<string[]> {
  const name = item.name || "";
  if (extname(name).toLowerCase() !== ".docx") return [];
  const data = await documentBytes(objects, skill.id, name);
  if (data === null) return [];
  const xml = docxDocumentXml(data);
  if (xml === null) return [];
  const names: string[] = [];
  const blocks = [...xml.matchAll(TBL_BLOCK)];
  blocks.forEach((block, index) => {
    const cells = [...block[0].matchAll(W_T)].map((m) => unescapeXml(m[1])).filter(Boolean);
    const label = cells.slice(0, 6).join(" ").trim();
    names.push(label ? label.slice(0, 80) : `Table ${index + 1}`);
  });
  return names;
}

export function tablesFromText(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const label = tableLabel(line);
    if (label && !names.includes(label)) names.push(label);
  }
  return names;
}

function tableLabel(line: string): string {
  for (const pattern of TABLE_LINES) {
    const match = pattern.exec(line);
    if (match) return match[0].split(/\s+/).filter(Boolean).join(" ");
  }
  return "";
}
