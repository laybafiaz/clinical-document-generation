import { randomBytes } from "node:crypto";
import type { Deps } from "../deps";
import type { User } from "../users/store";
import type { SkillRecord } from "../../shared/api/skills";
import type { SkillSession } from "./store";

export function newSessionId(): string {
  return `sks-${randomBytes(8).toString("hex")}`;
}

export function sessionSummary(skill: SkillRecord): string {
  const conversation = skill.conversation_summary.trim();
  if (conversation) return conversation.length <= 240 ? conversation : `${conversation.slice(0, 237)}...`;
  if (skill.description.trim()) return skill.description.trim();
  const name = skill.name.trim();
  if (name && !name.toLowerCase().startsWith("untitled")) return name;
  return "New skill session";
}

// A skill's session belongs to its owner; the owner's sessions are the scope.
export async function sessionForSkill(deps: Deps, skill: SkillRecord): Promise<SkillSession | undefined> {
  return (await deps.sessions.listFor(skill.owner)).find((session) => session.skillId === skill.id);
}

export async function pauseOtherSessions(deps: Deps, ownerEmail: string, keepId: string): Promise<void> {
  for (const session of await deps.sessions.listFor(ownerEmail)) {
    if (session.id === keepId || session.status !== "active") continue;
    await deps.sessions.append({ ...session, status: "paused" });
  }
}

// Called after every skill write: the session follows the skill.
export async function touchSession(deps: Deps, skill: SkillRecord): Promise<SkillSession | undefined> {
  const session = await sessionForSkill(deps, skill);
  if (!session) return undefined;
  const next: SkillSession = { ...session, lastActiveAt: deps.now(), summary: sessionSummary(skill) };
  if (skill.status === "published" || skill.status === "archived") next.status = "completed";
  else if (session.status !== "completed") {
    next.status = "active";
    await pauseOtherSessions(deps, session.ownerEmail, session.id);
  }
  await deps.sessions.append(next);
  return next;
}

export async function attachSession(deps: Deps, user: User, skill: SkillRecord): Promise<SkillSession> {
  const existing = await sessionForSkill(deps, skill);
  if (existing) return existing;
  const now = deps.now();
  const session: SkillSession = { id: newSessionId(), ownerEmail: user.email, skillId: skill.id, status: "active", summary: sessionSummary(skill), createdAt: now, lastActiveAt: now };
  await pauseOtherSessions(deps, user.email, session.id);
  await deps.sessions.append(session);
  return session;
}

export async function resumeSession(deps: Deps, session: SkillSession): Promise<SkillSession> {
  const next: SkillSession = { ...session, lastActiveAt: deps.now() };
  if (session.status !== "completed") {
    next.status = "active";
    await pauseOtherSessions(deps, session.ownerEmail, session.id);
  }
  await deps.sessions.append(next);
  return next;
}

export async function bindSessionSkill(deps: Deps, session: SkillSession, skillId: string): Promise<SkillSession> {
  const next: SkillSession = { ...session, skillId, lastActiveAt: deps.now() };
  await deps.sessions.append(next);
  return next;
}
