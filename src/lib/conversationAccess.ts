// Who may download a skill's Builder conversation (GET /api/skill-sessions/{sessionId}/transcript): its owner, and a
// Business Administrator reviewing it while it is in Admin Review, who neither owns nor tests it. One rule for the
// route (server/skill-sessions/transcript.ts) and the studio's menu, so the page never offers a download the server
// refuses. An SME tester never reads the creator's chat, whatever their persona (DF-12).
import { skillRoleOf } from "./skillRole";

export function mayReadConversation(
  skill: { owner?: string | null; status?: string | null; testers?: ReadonlyArray<{ email: string }> | null },
  viewer: { email: string; persona: string },
): boolean {
  const role = skillRoleOf(skill, viewer);
  return role === "owner" || (role === "reviewer" && skill.status === "needs-review");
}
