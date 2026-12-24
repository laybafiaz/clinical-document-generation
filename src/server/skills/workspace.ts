import { safeSegment, type ObjectStore } from "../data/gcs";
import { SkillMessage, type SkillFile, type SkillRecord } from "../../shared/api/skills";
import { SUB_SKILL_KEY } from "../../lib/subSkills";

// The GCS prefix of a skill is keyed by id, never by display name, so a
// rename relocates nothing:
//   skills/{skill_id}/skill.md · chat.json · {Name}_v{NN}_{YYYYMMDD}.md
//   skills/{skill_id}/documents/{filename} · examples/Example {NN}/…
//   skills/{skill_id}/documents/testing/{tester e-mail}/{filename} (a tester's own uploads)
// Revision files carry a two-digit version so they sort past nine.

const ILLEGAL = /[<>:"/\\|?*\x00-\x1f]/g;
const UNSAFE = /[^A-Za-z0-9._ -]+/g;
const TRAILING = /[. ]+$/;
const MAX_STEM = 80;

export function safeStem(name: string): string {
  let cleaned = name.replace(ILLEGAL, "").replace(UNSAFE, "");
  cleaned = cleaned.replace(/\s+/g, " ").trim().replace(TRAILING, "");
  if (cleaned.length > MAX_STEM) cleaned = cleaned.slice(0, MAX_STEM).replace(TRAILING, "");
  return cleaned || "untitled-skill";
}

export function fileSkillName(name: string): string {
  return safeStem(name).replace(/\s+/g, "");
}

function splitName(filename: string): { stem: string; suffix: string } {
  const base = filename.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return { stem: base, suffix: "" };
  return { stem: base.slice(0, dot), suffix: base.slice(dot) };
}

export function safeFilename(filename: string): string {
  const parts = splitName(filename);
  let stem = safeStem(parts.stem);
  const suffix = parts.suffix.toLowerCase();
  if (stem.length + suffix.length > MAX_STEM + 8) stem = stem.slice(0, Math.max(1, MAX_STEM - suffix.length)).replace(TRAILING, "");
  return stem ? `${stem}${suffix}` : `file${suffix}`;
}

export const exampleFolder = (index: number): string => `Example ${String(index).padStart(2, "0")}`;

// "1" → "01", "0.4" → "04", "1.0" → "10", "123" → "23".
export function normalizeVersion(label: string): string {
  const digits = label.replace(/\D/g, "") || "1";
  const kept = digits.length > 2 ? digits.slice(-2) : digits;
  return String(Number(kept)).padStart(2, "0");
}

// A two-digit label advances; anything else is only normalised.
export function nextRevisionVersion(label: string): string {
  const current = label.trim();
  const number = Number(normalizeVersion(current));
  return String(/^\d{2}$/.test(current) ? number + 1 : number).padStart(2, "0");
}

export function versionedFilename(name: string, label: string, when: Date = new Date()): string {
  const stamp = when.toISOString().slice(0, 10).replace(/-/g, "");
  return `${fileSkillName(name)}_v${normalizeVersion(label)}_${stamp}`;
}

export function artifactName(skill: Pick<SkillRecord, "name" | "version">, when?: Date): string {
  return `${versionedFilename(skill.name, skill.version, when)}.md`;
}

// --- object keys --------------------------------------------------------------

export const skillPrefix = (skillId: string): string => `skills/${safeSegment(skillId)}/`;
export const skillMdPath = (skillId: string): string => `${skillPrefix(skillId)}skill.md`;
export const chatJsonPath = (skillId: string): string => `${skillPrefix(skillId)}chat.json`;
export const revisionPath = (skillId: string, filename: string): string => `${skillPrefix(skillId)}${safeSegment(filename)}`;
export const examplePath = (skillId: string, folder: string, filename: string): string => `${skillPrefix(skillId)}examples/${safeSegment(folder)}/${safeSegment(filename)}`;
export const documentFilePath = (skillId: string, filename: string): string => `${skillPrefix(skillId)}documents/${safeSegment(filename)}`;

// A tester's upload is kept in a folder of its own, so its name never meets a creator's file or another tester's.
type StoredFile = Pick<SkillFile, "name" | "stage" | "uploaded_by">;
const testerUpload = (file: StoredFile) => file.stage === "testing";
export function skillFilePath(skillId: string, file: StoredFile): string {
  if (!testerUpload(file)) return documentFilePath(skillId, file.name);
  const folder = file.uploaded_by.trim().toLowerCase() || "unknown";
  return `${skillPrefix(skillId)}documents/testing/${safeSegment(folder)}/${safeSegment(file.name)}`;
}

// A tester upload from before the folders was stored among the creator's files, and is read from there.
export async function fileBytes(objects: ObjectStore, skillId: string, file: StoredFile): Promise<Buffer | null> {
  const data = await objects.readBytes(skillFilePath(skillId, file));
  if (data !== null || !testerUpload(file)) return data;
  return objects.readBytes(documentFilePath(skillId, file.name));
}

export async function fileStored(objects: ObjectStore, skillId: string, file: StoredFile): Promise<boolean> {
  if (await objects.exists(skillFilePath(skillId, file))) return true;
  return testerUpload(file) && objects.exists(documentFilePath(skillId, file.name));
}

// --- skill.md -----------------------------------------------------------------

export const STRUCTURING_HEADING = "Structuring questions";

// The skill's own documents: no SME tester uploads and no test results.
export function creatorFiles(skill: Pick<SkillRecord, "files">): SkillFile[] {
  return skill.files.filter((item) => item.stage !== "testing" && item.kind !== "test-result");
}

function frontMatter(skill: SkillRecord): string[] {
  const title = skill.name.trim() || "Untitled skill";
  const lines = ["---", `id: ${skill.id}`, `title: ${title}`];
  const department = skill.department.trim();
  if (department) lines.push(`department: ${department}`);
  lines.push(`type: ${skill.skill_type === "sub" ? "sub" : "orchestration"}`, `status: ${skill.status}`, "---", "");
  return lines;
}

function appendBlock(parts: string[], heading: string, text: string): void {
  const cleaned = text.trim();
  if (cleaned) parts.push(`## ${heading}\n\n${cleaned}`);
}

// The sub skill a section hands its writing to, read from its metadata, or "".
function handedTo(metadata: Record<string, unknown> | null | undefined): string {
  const value = metadata?.[SUB_SKILL_KEY];
  return typeof value === "string" ? value.trim() : "";
}

// What skill.md says under a section handed to a sub skill: its details live in that skill, not here.
export function handedSectionBody(subId: string): string {
  return `Written by the sub skill \`${subId}\`: its expectation, sources and rules apply to this section.`;
}

function sectionBody(content: string, metadata?: Record<string, unknown> | null): string {
  const sub = handedTo(metadata);
  if (sub) return handedSectionBody(sub);
  if (content.includes("**Expectation:**")) return content;
  return `**Expectation:** ${content || "Draft this section from the named sources only."}`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

// The section's other metadata as a fenced block. The sub skill link is left out: the section's body already names
// it (handedSectionBody), and a run reads the link from the stored section, never from skill.md.
function sectionMetadataBlock(metadata: Record<string, unknown> | null | undefined): string {
  if (!metadata) return "";
  const rest = Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== SUB_SKILL_KEY));
  if (Object.keys(rest).length === 0) return "";
  return "\n\n```json\n" + JSON.stringify(sortKeys(rest), null, 2) + "\n```";
}

// The anchor skill.md gives a section, `{#anchor}`, which the parser reads back as the section's id.
export function sectionAnchor(index: number, name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `section-${index}`;
}

function sectionBlock(index: number, name: string, content: string, metadata: Record<string, unknown> | null): string {
  const anchor = sectionAnchor(index, name);
  const title = name || "Section";
  return `## ${index}. ${title} {#${anchor}}\n\n${sectionBody(content, metadata)}${sectionMetadataBlock(metadata)}`.replace(/\s+$/, "");
}

const HEADING_LINE = /^##\s+(?:\d+\.\s+)?(.+?)(?:\s+\{#([^}]+)\})?\s*$/;

// skill.md with the block under one section's heading (the heading anchored `{#anchor}`, or titled `name`) replaced
// by `body`, up to the next heading. Null when skill.md has no such heading.
export function withSectionBody(markdown: string, anchor: string, name: string, body: string): string | null {
  const lines = markdown.split(/\r?\n/);
  const wanted = name.trim().toLowerCase();
  const start = lines.findIndex((line) => {
    const found = HEADING_LINE.exec(line);
    return Boolean(found) && (found![2] === anchor || (Boolean(wanted) && found![1].trim().toLowerCase() === wanted));
  });
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^##\s/.test(lines[end])) end += 1;
  const next = [...lines.slice(0, start + 1), "", body.trim(), "", ...lines.slice(end)];
  return `${next.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "")}\n`;
}

// Sets one section's details, on the record and in a written skill.md. The section is found by its place in the
// list; its block in skill.md by its anchor or title.
export function setSectionContent(skill: SkillRecord, index: number, content: string): void {
  const section = skill.sections[index];
  if (!section) return;
  section.content = content;
  if (!skill.skill_markdown.trim()) return;
  const name = String(section.name ?? "").trim();
  const metadata = section.metadata && Object.keys(section.metadata).length ? section.metadata : null;
  const block = `${sectionBody(content.trim(), metadata)}${sectionMetadataBlock(metadata)}`;
  skill.skill_markdown = withSectionBody(skill.skill_markdown, sectionAnchor(0, name), name, block) ?? skill.skill_markdown;
}

// A section handed to a sub skill keeps only its heading and the link here: its details are the sub skill's. Every
// linked section's content is cleared, and its block in a written skill.md says who writes it.
export function handSections(skill: SkillRecord): void {
  skill.sections.forEach((section, index) => {
    if (!handedTo(section.metadata)) return;
    if (!String(section.content ?? "").trim() && !skill.skill_markdown.trim()) return;
    setSectionContent(skill, index, "");
  });
}

interface RenderedSection {
  index: number;
  name: string;
  content: string;
  metadata: Record<string, unknown> | null;
}

// The skill's sections as skill.md renders them: empty ones skipped, the rest numbered from 1.
function renderedSections(skill: SkillRecord): RenderedSection[] {
  const rendered: RenderedSection[] = [];
  for (const section of skill.sections) {
    const name = String(section.name ?? "").trim();
    const content = String(section.content ?? "").trim();
    const metadata = section.metadata && Object.keys(section.metadata).length ? section.metadata : null;
    if (!name && !content && !metadata) continue;
    rendered.push({ index: rendered.length + 1, name, content, metadata });
  }
  return rendered;
}

function sectionBlocks(skill: SkillRecord): string[] {
  return renderedSections(skill).map(({ index, name, content, metadata }) => sectionBlock(index, name, content, metadata));
}

// Each rendered section's structured metadata by its anchor; the first section wins an anchor two share.
export function sectionMetadataByAnchor(skill: SkillRecord): Map<string, Record<string, unknown>> {
  const byAnchor = new Map<string, Record<string, unknown>>();
  for (const { index, name, metadata } of renderedSections(skill)) {
    const anchor = sectionAnchor(index, name);
    if (metadata && !byAnchor.has(anchor)) byAnchor.set(anchor, metadata);
  }
  return byAnchor;
}

function markdownParts(skill: SkillRecord): string[] {
  const parts: string[] = [];
  appendBlock(parts, "Purpose", skill.description);
  if (skill.do_not_use.trim()) appendBlock(parts, "What this skill does not do", skill.do_not_use);
  appendBlock(parts, "Rules", skill.instructions);
  if (skill.guardrails.trim()) appendBlock(parts, "Guardrails", skill.guardrails);
  if (skill.criteria.trim()) appendBlock(parts, "Evaluation criteria", skill.criteria);
  // Written out so an exported skill imports with them; the readiness gate's
  // `structure` family checks these.
  const questions = skill.structuring_questions.map((q) => q.trim()).filter(Boolean);
  if (questions.length) appendBlock(parts, STRUCTURING_HEADING, questions.map((q) => `- ${q}`).join("\n"));
  const sections = sectionBlocks(skill);
  if (sections.length) parts.push(sections.join("\n\n"));
  appendBlock(parts, "Verbatim", skill.verbatim_text);
  return parts;
}

// skill.md minus its ## Documents list, for readers who must not see the creator's file names.
export function withoutDocumentList(markdown: string): string {
  if (!markdown) return "";
  const kept: string[] = [];
  let skipping = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) skipping = line.trim() === "## Documents";
    if (!skipping) kept.push(line);
  }
  return `${kept.join("\n").replace(/\s+$/, "")}\n`;
}

// Canonical skill.md. Front matter is server-owned, including id and status.
export function composeMarkdown(skill: SkillRecord): string {
  const body = markdownParts(skill).join("\n\n") || "Describe the skill in the chat. It is written here.";
  return `${frontMatter(skill).join("\n")}${body}\n`;
}

const WRITTEN_FRONT_MATTER = /^---\s*\n[\s\S]*?\n---\s*\n?/;

// The agent's skill.md body under server-owned front matter, so id and status stay current.
export function renderMarkdown(skill: SkillRecord): string {
  const written = skill.skill_markdown.trim();
  if (!written) return composeMarkdown(skill);
  const body = written.replace(WRITTEN_FRONT_MATTER, "").replace(/^\n+/, "");
  return `${frontMatter(skill).join("\n")}${body}\n`;
}

// --- objects ------------------------------------------------------------------

export const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

// The canonical skill.md and chat.json for the current state, written side by side.
export async function writeWorkspace(objects: ObjectStore, skill: SkillRecord, messages: SkillMessage[]): Promise<{ skillMdUri: string; chatJsonUri: string }> {
  const [skillMdUri, chatJsonUri] = await Promise.all([
    objects.writeText(skillMdPath(skill.id), renderMarkdown(skill), MARKDOWN_CONTENT_TYPE),
    objects.writeText(chatJsonPath(skill.id), JSON.stringify({ messages }, null, 2), "application/json"),
  ]);
  return { skillMdUri, chatJsonUri };
}

export async function recordRevision(objects: ObjectStore, skill: SkillRecord, messages: SkillMessage[], when: Date = new Date()): Promise<string> {
  await writeWorkspace(objects, skill, messages);
  return objects.writeText(revisionPath(skill.id, artifactName(skill, when)), renderMarkdown(skill), MARKDOWN_CONTENT_TYPE);
}

// The chat transcript, or [] when the object is missing or unreadable (as before).
export async function readMessages(objects: ObjectStore, skillId: string): Promise<SkillMessage[]> {
  const text = await objects.readText(chatJsonPath(skillId));
  if (text === null) return [];
  try {
    const parsed = JSON.parse(text) as { messages?: unknown };
    return Array.isArray(parsed.messages) ? parsed.messages.map((item) => SkillMessage.parse(item)) : [];
  } catch {
    return [];
  }
}

export function documentBytes(objects: ObjectStore, skillId: string, filename: string): Promise<Buffer | null> {
  return objects.readBytes(documentFilePath(skillId, filename));
}
