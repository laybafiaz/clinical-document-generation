import { handle, json } from "@/server/http";
import { sampleCaller } from "@/server/agents/request";
import { HttpError } from "@/server/errors";
import { preRunQuestions } from "@/server/skills/preRun";
import { loadSkill } from "@/server/skills/service";
import { normalizeEmail } from "@/shared/email";
import { SkillPreRunRequest } from "@/shared/api/skills";

// DF-457: what the skill needs from the author before the caller's next test document and cannot settle itself
// (its declared inputs and structuring questions, what its text tells the writer to ask), with answers suggested from
// the caller's input documents, and which template it follows when it has more than one. The same people as a test
// run: the owner, or an assigned tester during SME review, whose questions read only their own uploads. 120s, past
// the questions call's own 90s, so its failure comes back as a note rather than the route's 504.
export const POST = handle({ auth: "required", body: SkillPreRunRequest, timeoutMs: 120_000 }, async ({ principal, params, body, deps }) => {
  const skill = await loadSkill(deps, params.skillId);
  if (!sampleCaller(skill, principal.user)) {
    throw new HttpError(403, "sample_not_allowed", "Only the skill's owner, or an assigned tester during SME review, can test this skill.");
  }
  const tester = normalizeEmail(skill.owner) === normalizeEmail(principal.user.email) ? "" : principal.user.email;
  return json(await preRunQuestions(deps, skill, tester, body.test_inputs, body.answers));
});
