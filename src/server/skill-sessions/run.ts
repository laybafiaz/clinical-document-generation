// Running the skill inside the building session (agent-conduct design 6, story C1): the run card's questions, and a
// test document run from the chat with its result and its line in the transcript.
//
// DECIDED: the route is session-scoped (POST /api/skill-sessions/{sessionId}/run), not skill-scoped. A session
// belongs to the skill's owner and holds the transcript the run writes into; a tester has no session and keeps the
// test panel's own run (skills/{id}/iterations). The run is the owner's only: it is refused before the lock for
// anyone else, so runIterationLocked never takes its tester path from here.
//
// DECIDED: one question source. The run card asks what the test document's pre-run step asks (skills/preRun.ts), and
// the run takes the test document's own body: its structuring answers, template and chosen input files included.
//
// DECIDED: one engine. The run is runIterationLocked under the skill's lock, the same lock a chat turn takes, so a
// run while a turn is in flight (or a turn during a run) is refused with 409 skill_busy and nothing is saved. Its
// transcript line is written in the same version row as the iteration.
import { runGate } from "../../lib/intake";
import type { Deps } from "../deps";
import { decisionSections } from "../documents/decisions";
import { HttpError } from "../errors";
import { withSkillLock } from "../locks";
import { clientMessages } from "../skills/access";
import { samePrincipal } from "../skills/lifecycle";
import { intakeOf, warmTemplateMapping } from "../skills/intake";
import { cachedNoTextLayer, sampleAgentsUrl, sampleInputFiles, sampleTestRun, type SampleIterationOptions } from "../skills/sample";
import { detailFor, loadSkill, runIterationLocked, viewerOf } from "../skills/service";
import { resolveSubSkills } from "../skills/subSkills";
import type { User } from "../users/store";
import type { SkillSessionRunRequest, SkillSessionRunResponse, SkillSessionRunSetup } from "../../shared/api/sessions";
import type { SkillMessage, SkillRecord } from "../../shared/api/skills";
import { ownedSession, requireCreator } from "./api";
import { runMessage, runResult } from "./runSummary";

// No input document yet; something else a run always needs is not settled yet.
export const RUN_NEEDS_INPUTS = "run_needs_inputs";
export const RUN_NOT_READY = "run_not_ready";
const NOT_OWNER = "Only the skill's owner can run it from the Skill Builder.";

// The reason a run may not start now, or "" when it may (lib/intake.ts runGate): an input document, and every item
// a run always needs, settled.
export function runBlocker(skill: SkillRecord, messages: readonly SkillMessage[]): string {
  return runGate(intakeOf(skill, messages))?.reason ?? "";
}

function requireRunnable(skill: SkillRecord, messages: readonly SkillMessage[]): void {
  const gate = runGate(intakeOf(skill, messages));
  if (gate) throw new HttpError(409, gate.item === "test_inputs" ? RUN_NEEDS_INPUTS : RUN_NOT_READY, gate.reason);
}

function requireSkillOwner(skill: SkillRecord, user: User): void {
  if (!samePrincipal(skill.owner, user.email)) throw new HttpError(403, "run_owner_only", NOT_OWNER);
}

async function sessionSkill(deps: Deps, user: User, sessionId: string): Promise<{ sessionId: string; skill: SkillRecord }> {
  requireCreator(user);
  const session = await ownedSession(deps, user, sessionId);
  const skill = await loadSkill(deps, session.skillId);
  requireSkillOwner(skill, user);
  return { sessionId: session.id, skill };
}

// Each answer that holds a value, by its key.
const answered = (items: readonly { key: string; answer: string | null }[]): Record<string, string> =>
  Object.fromEntries(items.flatMap((item) => (item.answer?.trim() ? [[item.key, item.answer]] : [])));

// What the run card needs beside the skill's questions, which it reads from the test document's own pre-run step
// (POST /api/skills/{skillId}/test-run/questions, skills/preRun.ts): whether a run may start, the input documents it
// may read with their kinds, the inputs the skill asks now and the owner's last answers to them and to its
// structuring questions (sampleTestRun), and the sections a skill edit changed since the owner's latest document.
export async function sessionRunSetup(deps: Deps, user: User, sessionId: string, env: Record<string, string | undefined> = process.env): Promise<SkillSessionRunSetup> {
  const { sessionId: id, skill } = await sessionSkill(deps, user, sessionId);
  const messages = await deps.skills.messages(skill.id);
  const subSkills = await resolveSubSkills(deps.skills, skill, { test: true }).catch(() => undefined);
  const scanned = sampleAgentsUrl(env) ? await cachedNoTextLayer(deps.objects, skill, "").catch(() => undefined) : undefined;
  const view = sampleTestRun(skill, user, env, subSkills, scanned);
  // The outline's template mapping is read before the gate, so it holds a run on a fresh process too.
  await warmTemplateMapping(deps.objects, skill);
  const reason = runBlocker(skill, messages);
  return {
    session_id: id,
    skill_id: skill.id,
    can_run: !reason,
    reason,
    agents: view.agents,
    input_files: sampleInputFiles(skill).map((file) => ({ name: file.name, kind: file.kind })),
    input_keys: view.inputs.map((item) => item.key),
    answers: answered(view.inputs),
    structuring: answered(view.structuring),
    notice: view.notes?.message ?? "",
    last: view.changes ? { iteration_id: view.changes.iterationId, changed: view.changes.sections, skill_wide: view.changes.skillWide } : null,
  };
}

// The input documents a regeneration's inherited choice named that the skill no longer has (sample.ts
// runInputSelection), so the reply can say they were left out.
function droppedFiles(record: SkillRecord, body: SkillSessionRunRequest, made: SkillRecord["iterations"][number]): string[] {
  if ((body.input_files ?? []).length || !(body.section_ids ?? []).length) return [];
  const base = record.iterations.find((item) => item.id === body.base_iteration.trim());
  const kept = new Set(made.input_selection ?? []);
  return (base?.input_selection ?? []).filter((name) => !kept.has(name));
}

// Run the skill from the chat: refused for anyone but the owner, while another change holds the skill, and while no
// input document is attached; otherwise one iteration through the test document's own engine, with its line in
// the transcript, and the result card's content.
export async function runInSession(
  deps: Deps,
  user: User,
  sessionId: string,
  body: SkillSessionRunRequest,
  agents: Omit<SampleIterationOptions, "principal"> = {},
): Promise<SkillSessionRunResponse> {
  const { sessionId: id, skill: first } = await sessionSkill(deps, user, sessionId);
  return withSkillLock(first.id, async () => {
    const skill = await loadSkill(deps, first.id);
    requireSkillOwner(skill, user);
    const messages = await deps.skills.messages(skill.id);
    await warmTemplateMapping(deps.objects, skill);
    requireRunnable(skill, messages);
    let line: SkillMessage | undefined;
    let result: SkillSessionRunResponse["result"] | undefined;
    let transcript: SkillMessage[] = [];
    // Never a supplied document (the schema refuses one): the engine writes every run from the chat.
    const next = await runIterationLocked(deps, user, skill.id, { ...body, output: "" }, agents, async (record) => {
      const made = record.iterations.at(-1)!;
      result = runResult(made, record.iterations.length, decisionSections(record), { dropped: droppedFiles(record, body, made) });
      line = runMessage(result, deps.now());
      // The chat as it is now, after a run that can take minutes, not as it was when the run started: the line is
      // added to it in the same write as the iteration, so nothing written meanwhile is lost.
      transcript = [...(await deps.skills.messages(record.id)), line];
      return transcript;
    });
    return { session_id: id, skill_id: next.id, result: result!, message: line!, messages: clientMessages(transcript), skill: await detailFor(deps, next, viewerOf(user)) };
  });
}

