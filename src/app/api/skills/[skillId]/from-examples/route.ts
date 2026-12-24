import { handle, json } from "@/server/http";
import { buildFromExamples } from "@/server/skills/fromExamples";
import { detailFor, viewerOf } from "@/server/skills/service";
import { SkillFromExamplesRequest } from "@/shared/api/skills";

// Longer than the analysis call's own 240 s, so its timeout is the one reported.
export const POST = handle({ auth: "required", body: SkillFromExamplesRequest, timeoutMs: 290_000 }, async ({ principal, params, body, deps }) => {
  const skill = await buildFromExamples(deps, principal.user, params.skillId, body.direction, body.model);
  return json(await detailFor(deps, skill, viewerOf(principal.user)));
});
