// Orchestration skills that hand sections to sub skills (story 4 on the PM's dev01 list, DF-4). A section of an
// orchestration skill names the sub skill that writes it in its metadata, `sub_skill: "<skill id>"`. The web
// resolves that routing before a run, as the agents' contract expects (contract.py SectionPlan: "with its routing
// already resolved by the web"): the section is sent with the sub skill's id, revision and expectation, and the
// agents stamp its units with that owner. The model path puts the same expectation in its prompt.
//
// What carries over from a sub skill is its first stated expectation (or, without one, its purpose) and its rules.
// Its other sections, mandatory text, guardrails and criteria do not: a sub skill writes one section here.
//
// A test run of the orchestration skill uses the current row of the creator's own sub skills (draft, in test or
// published), so both can be tested together, and another owner's sub skill at its latest published version; a
// broken link is refused, naming the section, so the creator fixes it. A real document uses the sub skill version
// pinned when the orchestration skill was published (pinSubSkills), so a sub skill's new version reaches documents
// only through a new orchestration version. A link with no pin (an orchestration skill published before pins
// existed, or whose sub skill had no published version then) is unresolved on a real document, never the latest
// published version; republishing the orchestration skill pins it. A link that does not resolve leaves the section to
// be written from its heading and the named sources (its details went to the sub skill: workspace.ts handSections),
// with a fixed note saying so, and never stops the document.
import { LIMITS, publishedVersion } from "../agents/contract";
import { skillOutline } from "../agents/request";
import { HttpError } from "../errors";
import { samePrincipal } from "./lifecycle";
import { SkillRecord } from "../../shared/api/skills";
import { subSkillLinkProblem } from "../../lib/sectionKinds";

export const SUB_SKILL_KEY = "sub_skill";

// The note on a real document's section whose sub skill could not be used. It names neither the link nor the sub
// skill: the link is the author's text, and the sub skill may be someone else's draft.
export const SUB_SKILL_NOTE = "This section's sub skill could not be used: it was written from the section's heading and the named sources only.";

// The note on a routed section when the document is written without the document agents (no AGENTS_URL).
export const SUB_SKILL_AGENTS_ONLY_NOTE = "This section's sub skill is used only when the document agents write the document.";

export interface SubSkillRoute {
  skillId: string;
  skillRev: string;
  name: string;
  // The orchestration skill's heading for the section.
  heading: string;
  expectation: string;
}

export type SubSkillRouting = SubSkillRoute | { note: string };

// By section id, as the request sends it (agents/request.ts skillOutline).
export type SubSkillRoutes = ReadonlyMap<string, SubSkillRouting>;

// The sub skill each routed section was published with, by section id (SkillRecord.sub_skill_pins).
export type SubSkillPins = Record<string, { skill_id: string; version: string }>;

export interface SkillLookup {
  get(skillId: string): Promise<SkillRecord | undefined>;
  history(skillId: string): Promise<{ status: string; raw: string }[]>;
}

// The statuses in which a creator's own sub skill can be used by a test run: not archived or withdrawn.
const TEST_STATUSES: ReadonlySet<string> = new Set(["draft", "mvp-review", "mvp-complete", "needs-review", "published"]);

// What a sub skill asks of the section it writes: its first stated expectation, or its purpose, and its rules.
export function subSkillExpectation(sub: SkillRecord): string {
  const own = skillOutline(sub)
    .map((section) => section.parsed.expectation.trim())
    .find(Boolean);
  const rules = sub.instructions.trim();
  return [own || sub.description.trim(), rules ? `Rules: ${rules}` : ""].filter(Boolean).join("\n\n");
}

export interface Link {
  sectionId: string;
  heading: string;
  // The sub skill's id, or null when the metadata is not a usable id.
  subId: string | null;
}

export function linksOf(skill: SkillRecord): Link[] {
  const links: Link[] = [];
  for (const { id, parsed, metadata } of skillOutline(skill)) {
    const raw = metadata?.[SUB_SKILL_KEY];
    if (raw === undefined || raw === null || raw === "") continue;
    const valid = typeof raw === "string" && !subSkillLinkProblem(metadata) && raw.trim() !== skill.id;
    links.push({ sectionId: id, heading: parsed.heading.trim() || id, subId: valid ? (raw as string).trim() : null });
  }
  return links;
}

// The sub skill at a published version from its history: `version` when given, else the latest. Undefined when the
// skill was withdrawn (archived) or never published at that version.
async function publishedRow(skills: SkillLookup, subId: string, version?: string): Promise<SkillRecord | undefined> {
  for (const row of await skills.history(subId)) {
    if (row.status === "archived") return undefined;
    if (row.status !== "published") continue;
    let parsed: SkillRecord;
    try {
      parsed = SkillRecord.parse(JSON.parse(row.raw));
    } catch {
      continue;
    }
    if (!publishedVersion(parsed.version)) continue;
    if (version === undefined || parsed.version === version) return parsed;
  }
  return undefined;
}

// The sub skill a run uses, or undefined when there is none it may use.
async function usableSub(skills: SkillLookup, skill: SkillRecord, subId: string, options: { test: boolean; version?: string }): Promise<SkillRecord | undefined> {
  // A real document takes exactly the pinned published revision from history; no pin, no sub skill.
  if (!options.test && !options.version) return undefined;
  const current = await skills.get(subId);
  if (!current || current.status === "archived") return undefined;
  if (!options.test) return publishedRow(skills, subId, options.version);
  if (samePrincipal(current.owner, skill.owner)) return TEST_STATUSES.has(current.status) ? current : undefined;
  return current.status === "published" && publishedVersion(current.version) ? current : publishedRow(skills, subId);
}

// `test` is a test run of the orchestration skill (its owner or a tester): a broken link is refused. Otherwise it is
// a real document: the pinned published version, and a link that does not resolve becomes SUB_SKILL_NOTE.
export async function resolveSubSkills(skills: SkillLookup, skill: SkillRecord, options: { test: boolean }): Promise<Map<string, SubSkillRouting>> {
  const routes = new Map<string, SubSkillRouting>();
  const links = linksOf(skill);
  if (!links.length) return routes;
  const pins = (skill.sub_skill_pins ?? {}) as SubSkillPins;
  const versionOf = (link: Link) => (!options.test && pins[link.sectionId]?.skill_id === link.subId ? pins[link.sectionId].version : undefined);
  const keyOf = (link: Link) => `${link.subId}@${versionOf(link) ?? ""}`;
  const wanted = new Map(links.filter((link) => link.subId).map((link) => [keyOf(link), link]));
  const loaded = new Map(
    await Promise.all(
      [...wanted].map(async ([key, link]) => [key, await usableSub(skills, skill, link.subId!, { test: options.test, version: versionOf(link) })] as const),
    ),
  );

  for (const link of links) {
    const refuse = (code: string, reason: string) => new HttpError(422, code, `Section "${link.heading}" ${reason}`, { section: link.sectionId });
    const fail = (error: HttpError) => {
      if (options.test) throw error;
      routes.set(link.sectionId, { note: SUB_SKILL_NOTE });
    };
    if (!link.subId) {
      fail(refuse("sub_skill_invalid", "names its sub skill with something other than another skill's id."));
      continue;
    }
    const sub = loaded.get(keyOf(link));
    if (!sub) {
      fail(refuse("sub_skill_unavailable", "names a sub skill that is not available to this skill."));
      continue;
    }
    if (sub.skill_type !== "sub") {
      fail(refuse("not_a_sub_skill", `names ${sub.name}, which is not a sub skill.`));
      continue;
    }
    const expectation = subSkillExpectation(sub);
    if (!expectation || expectation.length > LIMITS.expectation) {
      fail(refuse("sub_skill_unusable", `names ${sub.name}, which ${expectation ? `is longer than ${LIMITS.expectation} characters` : "states no expectation"}.`));
      continue;
    }
    routes.set(link.sectionId, { skillId: sub.id, skillRev: sub.version, name: sub.name, heading: link.heading, expectation });
  }
  return routes;
}

// The sub skill version each routed section uses from now on, recorded when the orchestration skill is published:
// the latest published version of each sub skill at that moment. A section whose sub skill has none is not pinned.
export async function pinSubSkills(skills: SkillLookup, skill: SkillRecord): Promise<SubSkillPins> {
  const pins: SubSkillPins = {};
  const links = linksOf(skill).filter((link) => link.subId);
  const latest = new Map(
    await Promise.all([...new Set(links.map((link) => link.subId!))].map(async (subId) => [subId, await publishedRow(skills, subId)] as const)),
  );
  for (const link of links) {
    const sub = latest.get(link.subId!);
    if (sub && sub.skill_type === "sub") pins[link.sectionId] = { skill_id: sub.id, version: sub.version };
  }
  return pins;
}

// The ids of the sections that name a sub skill, read from the metadata alone.
export function routedSectionIds(skill: SkillRecord): Set<string> {
  return new Set(linksOf(skill).map((link) => link.sectionId));
}

// The model path's instruction for the routed sections, empty when there are none.
export function subSkillPrompt(routes: SubSkillRoutes | undefined): string {
  const routed = [...(routes?.values() ?? [])].filter((route): route is SubSkillRoute => "skillId" in route);
  return routed
    .map((route) => `Section "${route.heading}" is written by the sub skill "${route.name}" (version ${route.skillRev}). For that section, follow it:\n${route.expectation}`)
    .join("\n\n");
}
