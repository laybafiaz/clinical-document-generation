// An orchestration skill's package of sub skills (DF-4). The orchestration skill only names the sub skill that
// writes a section (`sub_skill` in the section's metadata); the section's details move to the sub skill, which keeps
// its own instructions, resolved at generation (subSkills.ts). A sub skill made for a section of the orchestration
// skill (`part_of`) is in its package: it goes through MVP testing and review like any skill, is shown with the
// orchestration skill to its testers and reviewer (its skill.md with it, so they test the orchestration skill knowing
// what writes each handed section), and one not yet approved when the orchestration skill is
// published is published with it, so the published skill never names an unpublished sub skill. A sub skill from the
// library, made on its own, keeps its own approval and is only named here.
import type { SkillRecord, SubSkillPackageEntry } from "../../shared/api/skills";
import { recordEvent, publishedReleaseNumber, samePrincipal } from "./lifecycle";
import { linksOf, subSkillExpectation, type SkillLookup } from "./subSkills";
import { artifactName, renderMarkdown, withoutDocumentList } from "./workspace";

// The statuses a package sub skill is approved from with its orchestration skill: any not yet approved.
const UNAPPROVED: ReadonlySet<string> = new Set(["draft", "rejected", "mvp-review", "mvp-complete", "needs-review"]);

// The statuses in which an orchestration skill's sub skills can change; once it is with the Business Administrator
// or approved, a change waits for a new version.
export const PACKAGE_EDIT_STATUSES: ReadonlySet<string> = new Set(["draft", "rejected", "mvp-review", "mvp-complete"]);

export function inPackage(orchestration: SkillRecord, sub: SkillRecord): boolean {
  return (
    sub.part_of === orchestration.id &&
    sub.skill_type === "sub" &&
    samePrincipal(sub.owner, orchestration.owner) &&
    linksOf(orchestration).some((link) => link.subId === sub.id)
  );
}

// The orchestration skill whose package a sub skill is in, or undefined: never made for one, or no longer named by it.
export async function packageOwner(skills: Pick<SkillLookup, "get">, sub: SkillRecord): Promise<SkillRecord | undefined> {
  if (!sub.part_of.trim()) return undefined;
  const orchestration = await skills.get(sub.part_of);
  return orchestration && inPackage(orchestration, sub) ? orchestration : undefined;
}

// The sub skills in an orchestration skill's package, once each.
export async function packageMembers(skills: Pick<SkillLookup, "get">, orchestration: SkillRecord): Promise<SkillRecord[]> {
  const ids = [...new Set(linksOf(orchestration).flatMap((link) => (link.subId ? [link.subId] : [])))];
  const subs = await Promise.all(ids.map((id) => skills.get(id)));
  return subs.filter((sub): sub is SkillRecord => Boolean(sub) && inPackage(orchestration, sub!));
}

// Whether a sub skill's skill.md travels with the orchestration skill to its testers and reviewer: one in its package
// (tested and approved with it), or one already approved, which anyone who may see skills may read.
export function shareSubSkillMarkdown(orchestration: SkillRecord, sub: SkillRecord): boolean {
  return inPackage(orchestration, sub) || sub.status === "published";
}

// Each section the orchestration skill hands to a sub skill, in its order, as its package shows it.
export async function subSkillPackage(skills: Pick<SkillLookup, "get">, orchestration: SkillRecord): Promise<SubSkillPackageEntry[]> {
  const links = linksOf(orchestration).filter((link) => link.subId);
  return Promise.all(
    links.map(async (link) => {
      const sub = await skills.get(link.subId!);
      const shared = Boolean(sub) && shareSubSkillMarkdown(orchestration, sub!);
      return {
        section_id: link.sectionId,
        heading: link.heading,
        skill_id: link.subId!,
        name: sub?.name || link.subId!,
        status: sub?.status ?? "missing",
        version: sub?.version ?? "",
        in_package: Boolean(sub) && inPackage(orchestration, sub!),
        expectation: sub ? subSkillExpectation(sub) : "",
        skill_markdown: shared ? withoutDocumentList(renderMarkdown(sub!)) : "",
        artifact_name: shared ? artifactName(sub!) : "",
      };
    }),
  );
}

// A package sub skill still unapproved when its orchestration skill is published: published with it at its next
// release number, as an approval of its own would publish it. Undefined when it is already approved (or withdrawn)
// and so stays as it is.
export function approvedWithPackage(sub: SkillRecord, orchestration: SkillRecord, who: string, now: Date): SkillRecord | undefined {
  if (!UNAPPROVED.has(sub.status)) return undefined;
  const next = structuredClone(sub);
  next.status = "published";
  next.approved_by = who;
  next.returned_by = "";
  next.version = `${publishedReleaseNumber(sub) + 1}.0`;
  recordEvent(next, who, `Published · ${next.name} (approved with ${orchestration.name || orchestration.id})`, now);
  return next;
}
