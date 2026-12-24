import { handle, json } from "@/server/http";
import { sampleCaller } from "@/server/agents/request";
import { cachedNoTextLayer, sampleAgentsUrl, sampleTestRun } from "@/server/skills/sample";
import { loadSkill } from "@/server/skills/service";
import { resolveSubSkills } from "@/server/skills/subSkills";

// The Skill Builder's test panel: whether the document agents write the test document, the inputs a run can be
// given, the skill's sections, and which of them changed since the viewer's latest test document. Identifiers and
// headings only; no document text. A broken sub skill link does not stop the panel; the next run refuses it. With the
// agents configured, the PDFs whose cached extraction has no text layer are named, from the cache only.
export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  const skill = await loadSkill(deps, params.skillId);
  // Refused (by sampleTestRun) before any sub skill is looked up for someone who may not test the skill.
  const caller = sampleCaller(skill, principal.user);
  const subSkills = caller ? await resolveSubSkills(deps.skills, skill, { test: true }).catch(() => undefined) : undefined;
  const tester = caller && skill.owner.trim().toLowerCase() !== principal.user.email.trim().toLowerCase() ? principal.user.email : "";
  const scanned = caller && sampleAgentsUrl(process.env) ? await cachedNoTextLayer(deps.objects, skill, tester).catch(() => undefined) : undefined;
  return json(sampleTestRun(skill, principal.user, process.env, subSkills, scanned));
});
