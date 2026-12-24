import { allowedActions, allowedPages, pagesForSession } from "../auth/rbac";
import { toDate } from "../data/values";
import type { Deps } from "../deps";
import type { DocumentRecord } from "../documents/store";
import { HttpError } from "../errors";
import { favoriteItems } from "../favorites";
import { RETURNED_BY_BUSINESS_ADMIN, testingPassed } from "../skills/lifecycle";
import type { User } from "../users/store";
import type { SkillRecord, SkillSummary } from "../../shared/api/skills";
import type { UserSummary } from "../../shared/api/users";
import type { ActivityItem, DocumentSummary, HomeResponse, SkillUsage, StatItem } from "../../shared/api/home";

// Join the non-empty parts with a middle dot, so no row ends in a dangling separator.
export function meta(...parts: unknown[]): string {
  return parts.map((part) => String(part ?? "").trim()).filter(Boolean).join(" · ");
}

// A document version is a decimal label: 1 reads "1.0", 1.4 reads "1.4".
export function formatVersion(version: number): string {
  return Number.isInteger(version) ? version.toFixed(1) : String(version);
}

// Skill events carry only an ISO time; the feed shows the previous "Today HH:MM" style.
export function activityLabel(atIso: string, now: Date): string {
  const at = toDate(atIso);
  if (!at) return "";
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const time = at.toISOString().slice(11, 16);
  if (day(at) === day(now)) return `Today ${time}`;
  if (day(at) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday ${time}`;
  return `${day(at)} ${time}`;
}

function greeting(now: Date): string {
  const hour = now.getUTCHours();
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

const rejectedByBusinessAdmin = (skill: SkillRecord) => skill.status === "rejected" || (skill.status === "draft" && skill.returned_by === RETURNED_BY_BUSINESS_ADMIN);
const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const stat = (key: string, label: string, value: number): StatItem => ({ key, label, value });
const tile = (skill: SkillRecord, extra: Partial<SkillSummary> = {}): SkillSummary => ({
  id: skill.id, name: skill.name, meta: meta(skill.kind, skill.owner), status: skill.status, blocked: skill.suite_allowed === false, testing_passed: false, returned_by: "", skill_type: skill.skill_type, ...extra,
});

function base(user: User, kicker: string, lede: string, now: Date): HomeResponse {
  return {
    persona: user.persona, role: user.role, name: user.name, initials: user.initials, greeting: `${greeting(now)}, ${user.name}`, kicker, lede,
    allowed_pages: allowedPages(user.persona), allowed_actions: allowedActions(user.persona), stats: [],
    documents: null, skills: null, users: null, recent_activity: null, top_skills_usage: null, test_suite: null, ops_metrics: null, favorites: [],
  };
}

function documentSummary(document: DocumentRecord): DocumentSummary {
  return { id: document.id, title: document.title, meta: meta("DocGen", document.type, `v${formatVersion(document.version)}`, document.skill_id), status: document.status, skill_id: document.skill_id, skill_version: document.skill_version };
}

function skillUsage(skills: SkillRecord[], generated: DocumentRecord[]): SkillUsage[] {
  const usage = new Map<string, DocumentRecord[]>();
  for (const skill of skills) if (skill.kind === "Orchestrator" && skill.status === "published") usage.set(skill.id, []);
  for (const document of generated) {
    const key = document.skill_id || "(no skill)";
    usage.set(key, [...(usage.get(key) ?? []), document]);
  }
  const names = new Map(skills.map((skill) => [skill.id, skill.name]));
  return [...usage.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([skillId, documents]) => ({ skill_id: skillId, name: names.get(skillId) ?? (skillId || "Unlinked"), doc_count: documents.length, approved_count: documents.filter((d) => d.status === "approved").length }));
}

// Timestamped entries first, newest on top (a later entry wins a tie); dated labels after them. Eight rows.
function recentActivity(skills: SkillRecord[], generated: DocumentRecord[], now: Date): ActivityItem[] {
  const activity: ActivityItem[] = [];
  for (const document of generated) for (const entry of document.audit) activity.push({ at: entry.at, at_iso: entry.at_iso, who: entry.who, text: meta(entry.action, document.title) });
  for (const skill of skills) if (skill.suite_ran_at) activity.push({ at: skill.suite_ran_at, at_iso: "", who: "Test Suite", text: meta(skill.suite_note, skill.name) });
  for (const skill of skills) for (const entry of skill.audit_trail) activity.push({ at: activityLabel(entry.at_iso, now), at_iso: entry.at_iso, who: entry.who, text: entry.text });
  const ranked = activity
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aIso = Boolean(a.item.at_iso);
      const bIso = Boolean(b.item.at_iso);
      if (aIso !== bIso) return aIso ? -1 : 1;
      if (aIso) {
        const diff = (toDate(b.item.at_iso)?.getTime() ?? 0) - (toDate(a.item.at_iso)?.getTime() ?? 0);
        if (diff !== 0) return diff;
      } else if (a.item.at !== b.item.at) return a.item.at < b.item.at ? 1 : -1;
      return b.index - a.index;
    });
  return ranked.slice(0, 8).map(({ item }) => item);
}

function userSummaries(roster: User[], skills: SkillRecord[], generated: DocumentRecord[]): UserSummary[] {
  const count = (keys: string[]) => keys.reduce<Record<string, number>>((acc, key) => ({ ...acc, [key]: (acc[key] ?? 0) + 1 }), {});
  const docsByOwner = count(generated.map((d) => d.owner.trim().toLowerCase()));
  const skillsByOwner = count(skills.map((s) => s.owner.trim().toLowerCase()));
  // Owners are e-mails; older records may carry the display name instead.
  const owned = (counts: Record<string, number>, account: User) => {
    const email = account.email.trim().toLowerCase();
    const name = account.name.trim().toLowerCase();
    return (counts[email] ?? 0) + (name && name !== email ? (counts[name] ?? 0) : 0);
  };
  return [...roster].sort(byName).map((account) => ({
    email: account.email, name: account.name, role: account.role, skill_count: owned(skillsByOwner, account), doc_count: owned(docsByOwner, account), is_online: false, status: account.status, persona: account.persona,
  }));
}

export async function buildHome(deps: Deps, user: User): Promise<HomeResponse> {
  const payload = await personaHome(deps, user);
  return {
    ...payload,
    allowed_pages: pagesForSession(user.persona, Boolean(deps.config.toolService)),
    favorites: await favoriteItems(deps, user),
  };
}

async function personaHome(deps: Deps, user: User): Promise<HomeResponse> {
  const now = deps.now();
  const [skills, documents, roster] = await Promise.all([deps.skills.list(), deps.documents.list(), deps.users.list()]);
  const generated = documents.filter((document) => !document.read_only && (document.skill_id || document.bootstrapped));
  const mine = (owner: string) => owner.trim().toLowerCase() === user.email.trim().toLowerCase();

  switch (user.persona) {
    case "document-creator": {
      const payload = base(user, "Document Author · R&D content workspace", "Draft and complete documents, then start a new one or search Skill Studio.", now);
      const myDocs = documents.filter((document) => mine(document.owner));
      payload.stats = [stat("documents_draft", "My Documents (draft)", myDocs.filter((d) => d.status !== "approved").length), stat("documents_complete", "My Documents (complete)", myDocs.filter((d) => d.status === "approved").length)];
      payload.skills = skills.filter((skill) => skill.status === "published").sort(byName).map((skill) => tile(skill));
      payload.documents = myDocs.map(documentSummary);
      return payload;
    }
    case "skills-creator": {
      const payload = base(user, "Skills Creator · R&D content workspace", "Track each skill from optimization through review and publish, then start a new one.", now);
      const mySkills = skills.filter((skill) => mine(skill.owner));
      const count = (status: string) => mySkills.filter((skill) => skill.status === status).length;
      payload.stats = [
        stat("skills_in_progress", "My Skills - In Progress (Skill Optimization)", count("draft")),
        stat("skills_mvp_review", "My Skills - MVP Test", count("mvp-review")),
        stat("skills_mvp_complete", "My Skills - MVP Test Complete", count("mvp-complete")),
        stat("skills_rejected", "My Skills - Rejected", mySkills.filter(rejectedByBusinessAdmin).length),
        stat("skills_published", "My Skills - Approved", count("published")),
        stat("skills_needs_review", "My Skills - Admin Review", count("needs-review")),
      ];
      payload.skills = mySkills.map((skill) => tile(skill, { meta: meta(skill.kind, skill.eval_note), testing_passed: testingPassed(skill), returned_by: skill.returned_by }));
      return payload;
    }
    case "business-admin": {
      const payload = base(user, "Business Administrator · R&D content workspace", "Review skills waiting on a publishing decision, and follow usage and the audit trail.", now);
      const usage = skillUsage(skills, generated);
      const activity = recentActivity(skills, generated, now);
      payload.stats = [
        stat("skills_pending_review", "Skills - Publish Requests", skills.filter((s) => s.status === "needs-review").length),
        stat("skills_published", "Skills - Approved", skills.filter((s) => s.status === "published").length),
        stat("skills_archived", "Skills - Archived", skills.filter((s) => s.status === "archived").length),
        stat("skill_usage", "Skill Usage Report", usage.length),
        stat("audit_trail", "Audit Trail", activity.length),
      ];
      payload.skills = [...skills].sort(byName).map((skill) => tile(skill));
      payload.top_skills_usage = usage;
      payload.recent_activity = activity;
      return payload;
    }
    case "administrator": {
      const payload = base(user, "System Administrator · R&D content workspace", "See who is active, follow skill usage and the audit trail, and manage accounts.", now);
      const usage = skillUsage(skills, generated);
      const activity = recentActivity(skills, generated, now);
      payload.stats = [
        stat("pending_users", "Pending Role", roster.filter((u) => u.status === "pending").length),
        stat("active_users", "Active Users", roster.filter((u) => u.status === "active").length),
        stat("inactive_users", "Inactive Users", roster.filter((u) => u.status === "inactive").length),
        stat("user_report", "User Report", roster.length),
        stat("skill_usage", "Skill Usage Report", usage.length),
        stat("audit_trail", "Audit Trail", activity.length),
      ];
      payload.users = userSummaries(roster, skills, generated);
      payload.top_skills_usage = usage;
      payload.recent_activity = activity;
      return payload;
    }
    default:
      throw new HttpError(403, "forbidden", "Not allowed.");
  }
}
