// Session routes build on top of ./service (session lifecycle) and
// ../skills/service (skill persistence); kept apart from service.ts so this
// module and ../skills/service.ts can import each other without a cycle.
import { canDo, NO_SKILL_PERMISSION } from "../auth/rbac";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { GenAIError } from "../genai/vertex";
import { requireChatModel } from "../genai/models";
import { withSkillLock } from "../locks";
import { newSkill } from "../skills/lifecycle";
import { clientMessages } from "../skills/access";
import { detailFor, loadSkill, loadSkillCurrent, persistSkill } from "../skills/service";
import { nameTaken } from "../skills/validate";
import type { User } from "../users/store";
import { normalizeEmail } from "../../shared/email";
import type { SkillSessionDetail, SkillSessionMessages, SkillSessionSummary } from "../../shared/api/sessions";
import type { SkillChatRequest, SkillChatResponse } from "../../shared/api/chat";
import type { SkillRecord } from "../../shared/api/skills";
import { runUserTurn } from "./chat";
import { attachSession, resumeSession } from "./service";
import type { SkillSession } from "./store";

export function nextUntitledSkillName(records: readonly SkillRecord[]): string {
  const base = "Untitled skill";
  if (!nameTaken(records, base)) return base;
  let n = 2;
  while (nameTaken(records, `${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

export function requireCreator(user: User): void {
  if (!canDo(user.persona, "skill.create")) throw new HttpError(403, "not_creator", NO_SKILL_PERMISSION);
}

export async function ownedSession(deps: Deps, user: User, sessionId: string): Promise<SkillSession> {
  const session = await deps.sessions.get(sessionId);
  if (!session) throw new HttpError(404, "session_not_found", "Session not found.");
  if (session.ownerEmail !== normalizeEmail(user.email)) throw new HttpError(403, "session_forbidden", "You cannot access another user's session.");
  return session;
}

export function sessionSummaryOut(session: SkillSession, skill?: SkillRecord): SkillSessionSummary {
  return {
    session_id: session.id, skill_id: session.skillId, status: session.status, created_at: session.createdAt.toISOString(), last_active_at: session.lastActiveAt.toISOString(),
    summary: session.summary, skill_name: skill?.name ?? "", skill_status: skill?.status ?? "",
  };
}

export async function sessionDetailOut(deps: Deps, session: SkillSession, skill: SkillRecord): Promise<SkillSessionDetail> {
  return { ...sessionSummaryOut(session, skill), owner_email: session.ownerEmail, skill: await detailFor(deps, skill) };
}

export async function startSkillSession(deps: Deps, user: User): Promise<{ session: SkillSession; skill: SkillRecord }> {
  requireCreator(user);
  const records = await deps.skills.list();
  const skill = newSkill({ name: nextUntitledSkillName(records), owner: normalizeEmail(user.email), kind: "Orchestrator", skill_type: "orchestration", model: "demo" }, records.map((record) => record.id), deps.now());
  await persistSkill(deps, skill, { writeKind: "manual_save", actor: user.email, messages: [] });
  const session = await attachSession(deps, user, skill);
  return { session, skill };
}

export async function listSkillSessions(deps: Deps, user: User): Promise<SkillSessionSummary[]> {
  requireCreator(user);
  const skills = new Map((await deps.skills.list()).map((skill) => [skill.id, skill]));
  return (await deps.sessions.listFor(user.email)).map((session) => sessionSummaryOut(session, skills.get(session.skillId)));
}

export async function getSkillSession(deps: Deps, user: User, sessionId: string): Promise<SkillSessionDetail> {
  requireCreator(user);
  const session = await ownedSession(deps, user, sessionId);
  const skill = await deps.skills.get(session.skillId);
  if (!skill) throw new HttpError(404, "session_not_found", "Session not found.");
  return sessionDetailOut(deps, await resumeSession(deps, session), skill);
}

export async function sessionMessages(deps: Deps, user: User, sessionId: string): Promise<SkillSessionMessages> {
  requireCreator(user);
  const session = await ownedSession(deps, user, sessionId);
  const skill = await deps.skills.get(session.skillId);
  if (!skill) throw new HttpError(404, "session_not_found", "Session not found.");
  return { session_id: session.id, skill_id: skill.id, messages: clientMessages(await deps.skills.messages(skill.id)) };
}

// One structured-output model call per turn, and one more (two with a style guide) when the turn asks for a build
// from the examples that can run.
//
// The skill is read inside the skill's lock (the same one runIteration
// takes), not before it: a copy read before the lock can be older than a
// test document that finished in between, and the turn would persist that
// older copy over it. While the lock is held by another turn or a test
// document, the call is refused with 409 skill_busy and nothing is saved.
export async function postSessionMessage(deps: Deps, user: User, sessionId: string, body: SkillChatRequest): Promise<SkillChatResponse> {
  requireCreator(user);
  const session = await ownedSession(deps, user, sessionId);
  let model: string;
  try {
    model = requireChatModel(body.model);
  } catch (error) {
    if (error instanceof GenAIError) throw new HttpError(error.status, "invalid_model", error.message);
    throw error;
  }
  // The chat model answers every message. It also says what each attached file is (input, output, template) and
  // whether the message asks for the skill from them; then the build is worked out from how the inputs became the
  // output, with the message as the direction, and the reply proposes it for the colleague's yes (chat.ts answerTurn).
  const result = await withSkillLock(session.skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, session.skillId);
    return runUserTurn(deps, skill, body.text, model, { retry: body.retry, now: deps.now(), actorEmail: user.email, expectedRowVersion: rowVersion, accept: body.accept, decline: body.decline });
  });
  const detail = await detailFor(deps, result.skill);
  return {
    assistant_message: result.assistantMessage,
    skill_markdown: result.skill.skill_markdown,
    name: result.skill.name,
    department: result.skill.department,
    description: result.skill.description,
    instructions: result.skill.instructions,
    skill_type: result.skill.skill_type,
    sections: detail.sections,
    verbatim_text: result.skill.verbatim_text,
    missing_fields: result.skill.missing_fields,
    messages: clientMessages(result.messages),
    model: result.skill.model,
    live: result.live,
    skill: detail,
    session_id: session.id,
    skill_id: result.skill.id,
  };
}
