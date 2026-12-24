import { handle, json } from "@/server/http";
import { listSkillSessions, sessionDetailOut, startSkillSession } from "@/server/skill-sessions/api";

export const POST = handle({ auth: "required" }, async ({ principal, deps }) => {
  const { session, skill } = await startSkillSession(deps, principal.user);
  return json(await sessionDetailOut(deps, session, skill), { status: 201 });
});

export const GET = handle({ auth: "required" }, async ({ principal, deps }) => json(await listSkillSessions(deps, principal.user)));
