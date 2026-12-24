import { handle, json } from "@/server/http";
import { runInSession, sessionRunSetup } from "@/server/skill-sessions/run";
import { SkillSessionRunRequest } from "@/shared/api/sessions";

// The run card: what the skill asks before a run, the documents it reads, and whether it may start. Questions,
// file names and section ids only; no document text.
export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await sessionRunSetup(deps, principal.user, params.sessionId)));

// Runs the skill from the Builder chat: the owner only, under the skill's lock (409 skill_busy while a chat turn or
// another run holds it), through the test document's own engine. 290s, as the test document's own route
// (skills/{skillId}/iterations), so the sample's 270s budget ends first.
//
// Logs request id, principal, skill id, iteration, engine, section count and latency - never the document, the
// answers or the test case.
export const POST = handle({ auth: "required", body: SkillSessionRunRequest, timeoutMs: 290_000 }, async ({ principal, params, body, deps, requestId }) => {
  const started = Date.now();
  const result = await runInSession(deps, principal.user, params.sessionId, body);
  console.log(
    JSON.stringify({ at: new Date().toISOString(), requestId, principal: principal.user.email, skillId: result.skill_id, iteration: result.result.iteration_id, engine: result.result.engine, sections: result.result.sections.length, ms: Date.now() - started }),
  );
  return json(result);
});
