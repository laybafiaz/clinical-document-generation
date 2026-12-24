import matter from "gray-matter";
import { createHash } from "node:crypto";
import type { Skill, SkillSection } from "./types";

// Deterministic section hash - the basis of the "N sections affected" modal.
// Only the fields that change generation output feed the hash.
export function sectionHash(s: Omit<SkillSection, "contentHash">): string {
  const basis = JSON.stringify({
    heading: s.heading,
    expectation: s.expectation,
    sources: [...s.sources].sort(),
    mandatoryText: s.mandatoryText ?? "",
  });
  return createHash("sha256").update(basis).digest("hex").slice(0, 12);
}

// The headings a skill file uses for the skill's own instructions, never for a
// section of the document it writes. Skill Studio's skill.md carries all of
// them (src/server/skills/workspace.ts); read as sections, they each came back
// as an empty section left for an author.
export const SKILL_INSTRUCTION_HEADINGS: ReadonlySet<string> = new Set([
  "purpose",
  "what this skill does not do",
  "rules",
  "guardrails",
  "evaluation criteria",
  "qc validation criteria",
  "structuring questions",
  "verbatim",
  "documents",
  "skill metadata",
]);

const HEADING = /^##\s+(.*?)(?:\s*\{#([\w-]+)\})?\s*$/m;

// A section block looks like:
// ## 1. Background {#background}
// **Expectation:** ...
// **Sources:** protocol, ib
// **Mandatory text:** "..."
//
// When any heading carries an explicit {#id}, as Skill Studio's export and the
// bundled skills do, only those headings are document sections; any other H2
// is the skill's own text. Without anchors, every H2 but the instruction
// headings above is a section.
export function parseSkill(raw: string): Skill {
  const { data, content } = matter(raw);
  const sections: SkillSection[] = [];

  // Split on H2 headings, keep the heading line with its block.
  const headed = content
    .split(/\n(?=## )/g)
    .map((block) => ({ block, heading: block.match(HEADING) }))
    .filter((item): item is { block: string; heading: RegExpMatchArray } => item.heading !== null);
  const anchoredOnly = headed.some(({ heading }) => heading[2] !== undefined);
  for (const { block, heading: headingMatch } of headed) {
    if (!isDocumentSection(headingMatch, anchoredOnly)) continue;
    const headingRaw = headingMatch[1].trim();
    const explicitId = headingMatch[2];
    const id = explicitId ?? slug(headingRaw);

    const expectation = field(block, "Expectation") ?? "";
    const sourcesRaw = field(block, "Sources") ?? "";
    const sources = sourcesRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const mandatoryText = field(block, "Mandatory text")?.replace(/^["']|["']$/g, "");

    const partial = { id, heading: headingRaw, expectation, sources, mandatoryText };
    sections.push({ ...partial, contentHash: sectionHash(partial) });
  }

  return {
    id: String(data.id ?? "untitled"),
    version: String(data.version ?? "1"),
    title: String(data.title ?? headingFallback(sections)),
    sections,
    raw,
  };
}

// An anchored heading is always a section: it is how a skill names one, even
// one titled "Purpose". An unanchored heading is a section only in a skill that
// anchors none, and never when it is one of the instruction headings.
function isDocumentSection(heading: RegExpMatchArray, anchoredOnly: boolean): boolean {
  if (heading[2] !== undefined) return true;
  if (anchoredOnly) return false;
  return !SKILL_INSTRUCTION_HEADINGS.has(heading[1].trim().toLowerCase());
}

// Extract "**Label:** value" possibly spanning multiple lines until the next bold label, heading or code fence.
function field(block: string, label: string): string | undefined {
  const re = new RegExp(
    `\\*\\*${escapeRe(label)}:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\*\\*[A-Z][\\w ]*:\\*\\*|\\n##\\s|\\n\\s*\`\`\`|$)`,
    "i"
  );
  const m = block.match(re);
  return m ? m[1].trim().replace(/\s*\n\s*/g, " ") : undefined;
}

// Compare two skills → the section ids whose generation-relevant content changed.
export function diffSkills(prev: Skill, next: Skill): string[] {
  const prevMap = new Map(prev.sections.map((s) => [s.id, s.contentHash]));
  const affected: string[] = [];
  for (const s of next.sections) {
    if (prevMap.get(s.id) !== s.contentHash) affected.push(s.id);
  }
  const nextIds = new Set(next.sections.map((s) => s.id));
  for (const s of prev.sections) {
    if (!nextIds.has(s.id)) affected.push(s.id);
  }
  return affected;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/^[\d.\s]+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function headingFallback(sections: SkillSection[]): string {
  return sections[0]?.heading ?? "Untitled document";
}
