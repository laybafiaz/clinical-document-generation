import type { Deps } from "../deps";
import { PASSED_VERDICT, REVISIONS_VERDICT } from "../skills/lifecycle";
import type { User } from "../users/store";
import type { SkillComment, SkillRecord, SkillTester } from "../../shared/api/skills";
import { newNotificationId, type Notification } from "./store";

// Who hears about what:
// - Business Administrators: a skill its creator submitted for publication.
// - A skill's creator: approved, rejected or archived; each SME finishing; new feedback; a verdict.
// - An SME tester: being asked to test; the creator replying to their comment.
// - Document Creators: a newly published skill.
// - System Administrators: a first sign-in waiting for a role. Any user: their role set.
// A later notice of the same kind (recipient, subject, title) updates the
// unread one instead of stacking.

export const READY_FOR_REVIEW = "Skill ready for review";
export const READY_FOR_PUBLICATION = "Ready for publication";
export const SKILL_APPROVED = "Skill approved";
export const SKILL_REJECTED = "Skill rejected";
export const SKILL_ARCHIVED = "Skill archived";
export const TESTING_REQUESTED = "Testing requested";
export const TESTING_COMPLETE = "Testing complete";
export const ALL_TESTING_COMPLETE = "All testing complete";
export const NEW_FEEDBACK = "New feedback";
export const FEEDBACK_SENT = "Feedback sent";
export const SME_PASSED = "Passed";
export const REVISIONS_REQUESTED = "Needs revisions";
export const COMMENT_RESOLVED = "Comment resolved";
export const COMMENT_REPLY = "Reply to your comment";
export const NEW_SKILL = "New skill available";
export const ROLE_REQUESTED = "Role requested";
export const ROLE_ASSIGNED = "Role assigned";
export const ROLE_CHANGED = "Role changed";
export const INVITED_TO_AUTHOR = "Invited to author";

export const USER_SUBJECT = "user:";
// The subject of a notice about a document rather than a skill: `document:<id>`.
export const DOCUMENT_SUBJECT = "document:";

export type NotifyDeps = Pick<Deps, "notifications" | "users"> & { now?: () => Date };

async function activeUser(deps: NotifyDeps, email: string): Promise<User | undefined> {
  const user = await deps.users.get(email);
  return user && user.status === "active" ? user : undefined;
}

async function creatorFor(deps: NotifyDeps, owner: string): Promise<User | undefined> {
  const needle = owner.trim().toLowerCase();
  return needle.includes("@") ? activeUser(deps, needle) : undefined;
}

async function activeWithPersona(deps: NotifyDeps, persona: string): Promise<User[]> {
  return (await deps.users.list()).filter((user) => user.persona === persona && user.status === "active");
}

// Update the unread notice of this kind in place, or write a new one.
async function notify(deps: NotifyDeps, email: string, subjectId: string, subject: string, title: string, body: string): Promise<void> {
  const now = (deps.now ?? deps.notifications.now)();
  const existing = await deps.notifications.unreadFor(email, subjectId, title);
  const notice: Notification = existing
    ? { ...existing, skillName: subject, body, createdAt: now }
    : { id: newNotificationId(), recipientEmail: email, skillId: subjectId, skillName: subject, title, body, createdAt: now, readAt: null };
  await deps.notifications.append(notice);
}

const notifySkill = (deps: NotifyDeps, email: string, skill: SkillRecord, title: string, body: string) => notify(deps, email, skill.id, skill.name, title, body);
const notifyUser = (deps: NotifyDeps, email: string, about: User, title: string, body: string) => notify(deps, email, `${USER_SUBJECT}${about.email}`, about.name, title, body);

// --- accounts (Plan 1) -----------------------------------------------------------

export async function notifyRoleRequested(deps: NotifyDeps, about: User): Promise<void> {
  for (const admin of await activeWithPersona(deps, "administrator")) {
    await notifyUser(deps, admin.email, about, ROLE_REQUESTED, `${about.name} (${about.email}) signed in for the first time and is waiting for a role.`);
  }
}

export async function notifyRoleSet(deps: NotifyDeps, user: User, actorName: string, first: boolean): Promise<void> {
  const [title, body] = first
    ? [ROLE_ASSIGNED, `${actorName} gave you the ${user.role} role. Welcome to DocGen.`]
    : [ROLE_CHANGED, `${actorName} changed your role to ${user.role}.`];
  await notifyUser(deps, user.email, user, title, body);
}

// --- Business Administrators -----------------------------------------------------

export async function notifySkillForPublication(deps: NotifyDeps, skill: SkillRecord, actorName: string): Promise<void> {
  for (const admin of await activeWithPersona(deps, "business-admin")) {
    await notifySkill(deps, admin.email, skill, READY_FOR_PUBLICATION, `${actorName} finished SME testing and submitted ${skill.name} for publication.`);
  }
}

// --- the skill's creator -----------------------------------------------------------

const CREATOR_COPY: Record<string, [string, (actor: string, name: string) => string]> = {
  publish: [SKILL_APPROVED, (actor, name) => `${actor} approved ${name}. It is now published.`],
  reject: [SKILL_REJECTED, (actor, name) => `${actor} rejected ${name}.`],
  archive: [SKILL_ARCHIVED, (actor, name) => `${actor} archived ${name}.`],
};

export async function notifySkillCreator(deps: NotifyDeps, skill: SkillRecord, actorName: string, decision: string): Promise<void> {
  const copy = CREATOR_COPY[decision];
  const creator = await creatorFor(deps, skill.owner);
  if (copy && creator && creator.name !== actorName) await notifySkill(deps, creator.email, skill, copy[0], copy[1](actorName, skill.name));
  if (decision === "publish") {
    for (const user of await activeWithPersona(deps, "document-creator")) {
      if (creator && user.email === creator.email) continue;
      await notifySkill(deps, user.email, skill, NEW_SKILL, `${skill.name} is now published in Skill Studio and ready to use.`);
    }
  }
}

function shortNote(text: string): string {
  const flat = text.split(/\s+/).filter(Boolean).join(" ");
  return flat.length > 120 ? `${flat.slice(0, 117).replace(/\s+$/, "")}…` : flat;
}

// Receiver side of an SME outcome: the outcome is the tag, the message says who sent feedback.
export function outcomeCopy(testerName: string, skillName: string, verdict: string): [string, string] {
  const text = verdict.trim();
  const passed = PASSED_VERDICT.exec(text);
  const revisions = REVISIONS_VERDICT.exec(text);
  let title: string;
  let note: string;
  if (passed) [title, note] = [SME_PASSED, shortNote(passed[1])];
  else if (revisions) [title, note] = [REVISIONS_REQUESTED, shortNote(revisions[1])];
  else [title, note] = [FEEDBACK_SENT, shortNote(text)];
  return [title, `${testerName} sent feedback on ${skillName}${note ? `: “${note}”` : "."}`];
}

function testingProgress(skill: SkillRecord): string {
  const done = skill.testers.filter((item) => item.status === "complete").length;
  const total = skill.testers.length;
  if (total && done === total && skill.status === "draft") return " It is back in Draft: revise it, then send it to the SMEs again.";
  if (total && done === total) return total === 1 ? " All testing is done. You can submit it for publication." : ` All ${total} SMEs have finished. You can submit it for publication.`;
  return total ? ` ${done} of ${total} SMEs have finished.` : "";
}

export async function notifyTestingComplete(deps: NotifyDeps, skill: SkillRecord, testerName: string, verdict = ""): Promise<void> {
  const creator = await creatorFor(deps, skill.owner);
  if (!creator || creator.name === testerName) return;
  const [title, outcomeBody] = verdict.trim() ? outcomeCopy(testerName, skill.name, verdict) : [TESTING_COMPLETE, `${testerName} completed testing ${skill.name}.`];
  // A quoted note already closes the sentence.
  let body = outcomeBody;
  if (!/[.!?][”"']?$/.test(body)) body += ".";
  await notifySkill(deps, creator.email, skill, title, body + testingProgress(skill));
}

export async function notifyVerdict(deps: NotifyDeps, skill: SkillRecord, testerName: string, verdict: string): Promise<void> {
  const creator = await creatorFor(deps, skill.owner);
  if (!creator || creator.name === testerName) return;
  const [title, body] = outcomeCopy(testerName, skill.name, verdict);
  await notifySkill(deps, creator.email, skill, title, body);
}

export async function notifyFeedback(deps: NotifyDeps, skill: SkillRecord, author: { email: string; name: string }, where: { document: number; page?: number; section?: string }): Promise<void> {
  const creator = await creatorFor(deps, skill.owner);
  if (!creator || creator.email === author.email) return;
  let place = `Document ${where.document}`;
  if (where.page) place += `, page ${where.page}`;
  if (where.section) place += ` (${where.section})`;
  await notifySkill(deps, creator.email, skill, NEW_FEEDBACK, `${author.name} commented on ${place} of ${skill.name}.`);
}

// --- SME testers -----------------------------------------------------------------

export async function notifyTestersAssigned(deps: NotifyDeps, skill: SkillRecord, newcomers: SkillTester[], actorName: string): Promise<void> {
  for (const tester of newcomers) {
    const user = await activeUser(deps, tester.email);
    if (!user || user.name === actorName) continue;
    await notifySkill(deps, user.email, skill, TESTING_REQUESTED, `${actorName} asked you to test ${skill.name}. Generate a test document and share your feedback.`);
  }
}

// --- documents -------------------------------------------------------------------

// An invited author hears which sections are theirs, or that the whole document is.
export async function notifyDocumentAuthorInvited(deps: NotifyDeps, email: string, document: { id: string; title: string }, actorName: string, sectionHeadings: string[]): Promise<void> {
  const user = await activeUser(deps, email);
  if (!user) return;
  const what = sectionHeadings.length ? `${sectionHeadings.length === 1 ? "the section" : "the sections"} ${sectionHeadings.join(", ")} of` : "";
  const body = `${actorName} invited you to author ${what ? `${what} ` : ""}${document.title}.`;
  await notify(deps, user.email, `${DOCUMENT_SUBJECT}${document.id}`, document.title, INVITED_TO_AUTHOR, body);
}

export async function notifyCommentReply(deps: NotifyDeps, skill: SkillRecord, comment: SkillComment, replier: { email: string; name: string }, status: string): Promise<void> {
  const author = await activeUser(deps, comment.author_email);
  if (!author || author.email === replier.email) return;
  const [title, body] = status === "resolved"
    ? [COMMENT_RESOLVED, `${replier.name} replied to your comment on ${skill.name} and marked it resolved.`]
    : [COMMENT_REPLY, `${replier.name} replied to your comment on ${skill.name}.`];
  await notifySkill(deps, author.email, skill, title, body);
}
