import type { User } from "../users/store";
import type { SkillRecord } from "../../shared/api/skills";
import type { NotificationOut } from "../../shared/api/notifications";
import {
  ALL_TESTING_COMPLETE, COMMENT_REPLY, COMMENT_RESOLVED, DOCUMENT_SUBJECT, FEEDBACK_SENT, INVITED_TO_AUTHOR, NEW_FEEDBACK, NEW_SKILL, outcomeCopy, READY_FOR_PUBLICATION, READY_FOR_REVIEW,
  REVISIONS_REQUESTED, ROLE_ASSIGNED, ROLE_CHANGED, ROLE_REQUESTED, SKILL_APPROVED, SKILL_ARCHIVED, SKILL_REJECTED, SME_PASSED, TESTING_COMPLETE, TESTING_REQUESTED, USER_SUBJECT,
} from "./notify";
import type { Notification } from "./store";

export interface Lookups {
  skill(id: string): SkillRecord | undefined;
  user(email: string): User | undefined;
}

const TONES: Record<string, string> = {
  [READY_FOR_REVIEW]: "warning", [READY_FOR_PUBLICATION]: "warning", [SKILL_APPROVED]: "success", [SKILL_REJECTED]: "danger", [SKILL_ARCHIVED]: "info",
  [TESTING_REQUESTED]: "warning", [TESTING_COMPLETE]: "success", [ALL_TESTING_COMPLETE]: "success", [NEW_FEEDBACK]: "warning", [FEEDBACK_SENT]: "info",
  [SME_PASSED]: "success", [REVISIONS_REQUESTED]: "warning", [COMMENT_RESOLVED]: "success", [COMMENT_REPLY]: "info", [NEW_SKILL]: "success",
  [ROLE_REQUESTED]: "warning", [ROLE_ASSIGNED]: "success", [ROLE_CHANGED]: "info", [INVITED_TO_AUTHOR]: "info",
};

// Titles earlier builds stored for an SME's outcome; shown with today's wording.
const LEGACY_OUTCOME_TITLES = new Set(["Verdict recorded", "SME passed", "Revisions requested"]);
const LEGACY_BODIES: [RegExp, "verdict" | "passed" | "revisions"][] = [
  [/^(.+?) recorded a verdict on (.+?): “([\s\S]*)”$/, "verdict"],
  [/^(.+?) passed (.+?)\.(?: “([\s\S]*)”)?$/, "passed"],
  [/^(.+?) asked for revisions to (.+?)\.(?: “([\s\S]*)”)?$/, "revisions"],
];

export function present(record: Notification): [string, string] {
  if (!LEGACY_OUTCOME_TITLES.has(record.title)) return [record.title, record.body];
  for (const [pattern, kind] of LEGACY_BODIES) {
    const match = pattern.exec(record.body.trim());
    if (!match) continue;
    if (kind === "verdict") return outcomeCopy(match[1], match[2], match[3]);
    return outcomeCopy(match[1], match[2], `${kind === "passed" ? "Passed" : "Needs revisions"}: ${match[3] ?? ""}`);
  }
  return [record.title, record.body];
}

export function toneFor(record: Notification): string {
  return TONES[present(record)[0]] ?? "info";
}

const STAGE_LABELS: Record<string, string> = {
  draft: "Draft", "mvp-review": "MVP Test", "mvp-complete": "MVP Test Complete",
  "needs-review": "Admin Review", published: "Approved", rejected: "Rejected", archived: "Archived",
};
const PAST_TESTING = new Set(["needs-review", "published", "rejected", "archived"]);
const CREATOR_STEPS = new Set([NEW_FEEDBACK, TESTING_COMPLETE, ALL_TESTING_COMPLETE, SME_PASSED, REVISIONS_REQUESTED, FEEDBACK_SENT]);

// Whether the step this notice asked for has been taken, and the stage things
// are at now. A done notice is greyed out and no longer counts as unread.
export function progressFor(record: Notification, lookups: Lookups): { done: boolean; stage: string } {
  if (record.skillId.startsWith(DOCUMENT_SUBJECT)) return { done: false, stage: "" };
  if (record.skillId.startsWith(USER_SUBJECT)) {
    if (record.title !== ROLE_REQUESTED) return { done: false, stage: "" };
    const user = lookups.user(record.skillId.slice(USER_SUBJECT.length));
    if (!user || user.status === "pending") return { done: false, stage: "" };
    return { done: true, stage: user.persona ? `Role assigned · ${user.role}` : "Handled" };
  }
  const skill = lookups.skill(record.skillId);
  if (!skill) return { done: false, stage: "" };
  const stage = STAGE_LABELS[skill.status] ?? "";
  if (record.title === TESTING_REQUESTED) {
    const mine = skill.testers.find((item) => item.email.toLowerCase() === record.recipientEmail.toLowerCase());
    if (mine && mine.status === "complete" && mine.verdict.trim()) return { done: true, stage: "Test submitted" };
    return { done: PAST_TESTING.has(skill.status), stage };
  }
  if (record.title === READY_FOR_PUBLICATION || record.title === READY_FOR_REVIEW) return { done: skill.status !== "needs-review", stage };
  if (CREATOR_STEPS.has(record.title) || LEGACY_OUTCOME_TITLES.has(record.title)) return { done: PAST_TESTING.has(skill.status), stage };
  return { done: false, stage: "" };
}

// A handled request stops asking for action: say what happened instead.
export function doneBody(record: Notification, body: string, stage: string): string {
  const name = record.skillName || "this skill";
  if (record.title === TESTING_REQUESTED) return stage === "Test submitted" ? `You tested ${name}.` : `Testing is closed for ${name}.`;
  if (record.title === READY_FOR_PUBLICATION || record.title === READY_FOR_REVIEW) return stage ? `${name} is ${stage.toLowerCase()}.` : body;
  return body;
}

export function hrefFor(record: Notification): string {
  if (!record.skillId || record.skillId.startsWith(USER_SUBJECT)) return "/";
  if (record.skillId.startsWith(DOCUMENT_SUBJECT)) return `/docgen/${record.skillId.slice(DOCUMENT_SUBJECT.length)}`;
  return `/skills/${record.skillId}`;
}

export function toOut(record: Notification, lookups: Lookups): NotificationOut {
  const { done, stage } = progressFor(record, lookups);
  const [title, presented] = present(record);
  return {
    id: record.id, skill_id: record.skillId, skill_name: record.skillName, title,
    body: done ? doneBody(record, presented, stage) : presented,
    tone: toneFor(record), href: hrefFor(record), created_at: record.createdAt.toISOString(), read: record.readAt !== null, done, stage,
  };
}
