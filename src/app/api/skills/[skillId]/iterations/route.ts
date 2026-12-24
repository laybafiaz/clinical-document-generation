import { handle, json } from "@/server/http";
import { detailFor, runIteration, viewerOf } from "@/server/skills/service";
import { SkillIterationRequest } from "@/shared/api/skills";

// 290s, not the document model's own 180s: with equal timeouts the route's
// generic 504 (registered first) always wins the race, hiding the model's
// own clearer document_model_timeout code and message. With the document
// agents, the sample's own 270s budget (skills/sample.ts SAMPLE_BUDGET_MS)
// ends first, so the sections written before it are kept.
//
// Logs request id, principal, skill id, model id, latency and live - never
// the generated document (as the assistant route does).
export const POST = handle({ auth: "required", body: SkillIterationRequest, timeoutMs: 290_000 }, async ({ principal, params, body, deps, requestId }) => {
  const started = Date.now();
  const skill = await runIteration(deps, principal.user, params.skillId, body);
  const iteration = skill.iterations.at(-1);
  console.log(
    JSON.stringify({ at: new Date().toISOString(), requestId, principal: principal.user.email, skillId: skill.id, model: iteration?.model ?? "", engine: iteration?.engine ?? "model", sections: iteration?.units?.length ?? 0, live: Boolean(iteration?.model), ms: Date.now() - started }),
  );
  return json(await detailFor(deps, skill, viewerOf(principal.user)));
});
