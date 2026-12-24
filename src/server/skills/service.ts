import { canDo, canPage } from "../auth/rbac";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { toJson } from "../data/values";
import { withSkillLock } from "../locks";
import { notifyCommentReply, notifyFeedback, notifySkillCreator, notifySkillForPublication, notifyTestersAssigned, notifyTestingComplete, notifyVerdict } from "../notifications/notify";
import { attachSession, sessionForSkill, touchSession } from "../skill-sessions/service";
import type { User } from "../users/store";
import { normalizeEmail } from "../../shared/email";
import { TESTER_INPUT_KINDS, type SkillCommentRequest, type SkillCreateRequest, type SkillDetail, type SkillIterationRequest, type SkillMatch, type SkillMessage, type SkillRecord, type SkillSummary, type SkillUpdateRequest, type SkillVersionSummary } from "../../shared/api/skills";
import { generatedByTester, requireOwner, requireVisible, roleOn, summary, toDetail, visibleToTester, type Viewer } from "./access";
import { fillMissingDefinition } from "./drafts";
import { addFile, refuseSpreadsheetTemplate, removeFile } from "./files";
import { applyFileMetadata, computeFileMetadata, wantsMetadata } from "./fileMetadata";
import { addIteration, writeExample } from "./generate";
import { TESTING_STATUSES } from "../agents/request";
import { addSampleIteration, requireInputsStored, runInputSelection, sampleAgentsUrl, type SampleIterationOptions } from "./sample";
import { chosenTemplate } from "./runTemplates";
import { pinSubSkills, resolveSubSkills, SUB_SKILL_KEY, subSkillExpectation } from "./subSkills";
import { approvedWithPackage, PACKAGE_EDIT_STATUSES, packageMembers, packageOwner, subSkillPackage } from "./subSkillPackage";
import { subSkillLinkProblem } from "../../lib/sectionKinds";
import {
  addComment, assignTesters, completeTest, decideSkill, isTester, recordVerdict, replyToComment, setCommentStatus, slugify, submitForPublication, submitSkill, uniqueId,
  applyUpdate, bumpMinorVersion, NEEDS_NEW_VERSION, newSkill, restoreVersion, RESTORE_WHILE_PUBLISHED, samePrincipal, skillDefinitionChanged, startNewVersion,
} from "./lifecycle";
import { missingRequired, nameTaken, parseSkillType, requireCompleteDefinition, requireSkillName, requireUniqueName } from "./validate";
import { fileBytes, handSections, recordRevision, setSectionContent, skillPrefix } from "./workspace";
import { readinessOf, requireReadyForReview } from "./readiness";
import { OWNER_FILE_KINDS, TESTER_FILE_KINDS, type IntakeItemId, type IntakeState, type SkillFileKindRequest, type SkillIntakeDecisionRequest, type SkillReadiness } from "../../shared/api/skills";
import { allowedDecisions } from "../../lib/intake";
import { confirmTemplateMapping, intakeOf, warmTemplateMapping } from "./intake";
import { pinTemplate } from "../render/templatePin";
import { forgetSkillTemplateMaps } from "../render/templateMapping";

export const viewerOf = (user: User): Viewer => ({ email: user.email, name: user.name, persona: user.persona });

export async function loadSkill(deps: Deps, skillId: string): Promise<SkillRecord> {
  return (await loadSkillCurrent(deps, skillId)).skill;
}

export async function loadSkillCurrent(deps: Deps, skillId: string): Promise<{ skill: SkillRecord; rowVersion: number }> {
  const row = await deps.skills.getCurrent(skillId);
  if (!row) throw new HttpError(404, "skill_not_found", "Skill not found.");
  return { skill: row.record, rowVersion: row.rowVersion };
}

// created_by is always an e-mail; callers that only have a display name are resolved here.
export async function actorEmail(deps: Deps, actor: string): Promise<string> {
  const value = actor.trim();
  if (!value || value.includes("@")) return value;
  const match = (await deps.users.list()).find((user) => user.name.trim().toLowerCase() === value.toLowerCase());
  return match?.email ?? value;
}

export interface PersistOptions {
  writeKind?: string;
  actor?: string;
  // The chat to write alongside; read from the workspace when not given, so a
  // write never drops it.
  messages?: SkillMessage[];
  expectedRowVersion?: number;
}

// Every skill mutation ends here: one version row, the workspace, and the session.
export async function persistSkill(deps: Deps, skill: SkillRecord, options: PersistOptions = {}): Promise<number> {
  const messages = options.messages ?? (await deps.skills.messages(skill.id));
  const createdBy = (await actorEmail(deps, options.actor ?? "")) || skill.owner;
  const rowVersion = await deps.skills.append(skill, messages, {
    writeKind: options.writeKind ?? "manual_save",
    createdBy,
    expectedRowVersion: options.expectedRowVersion,
  });
  await touchSession(deps, skill);
  return rowVersion;
}

export async function detailFor(deps: Deps, skill: SkillRecord, viewer?: Viewer, rowVersion?: number): Promise<SkillDetail> {
  const [messages, session, subSkills, packageOf] = await Promise.all([
    deps.skills.messages(skill.id),
    sessionForSkill(deps, skill),
    subSkillPackage(deps.skills, skill),
    packageOwner(deps.skills, skill),
  ]);
  // toDetail applies the viewer's role on the skill to everything, a test document's sections and sources included.
  // The outline item reads the Word template's headings, kept in memory once read (skills/intake.ts).
  await warmTemplateMapping(deps.objects, skill);
  const detail = toDetail(skill, messages, session?.id ?? "", viewer, { documentModel: deps.config.documentModel });
  // The row version is the owner's, to make a write from this read refusable when it is stale; no one else is given it.
  const own = rowVersion !== undefined && viewer !== undefined && samePrincipal(skill.owner, viewer.email);
  return { ...detail, sub_skill_package: subSkills, package_of_name: packageOf ? packageOf.name || packageOf.id : "", ...(own ? { row_version: rowVersion } : {}) };
}

const byName = (a: SkillRecord, b: SkillRecord): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export async function listSkills(deps: Deps, user: User, q: string | null): Promise<SkillSummary[]> {
  if (!canPage(user.persona, "skills") && !canPage(user.persona, "skill")) throw new HttpError(403, "forbidden", "Not allowed to view skills.");
  const all = await deps.skills.list();
  let rows = all;
  if (user.persona === "document-creator") rows = all.filter((skill) => skill.status === "published");
  else if (user.persona === "skills-creator") rows = all.filter((skill) => samePrincipal(skill.owner, user.email));
  const needle = (q ?? "").trim().toLowerCase();
  if (needle) rows = rows.filter((skill) => `${skill.name} ${skill.kind} ${skill.owner} ${skill.status}`.toLowerCase().includes(needle));
  return [...rows].sort(byName).map(summary);
}

// Name or description overlap; the exact-name rule lives in validate.ts.
export async function similarSkills(deps: Deps, name: string, description: string): Promise<SkillMatch[]> {
  const needles = [name, description].map((part) => part.trim().toLowerCase()).filter((part) => part.length >= 4);
  if (!needles.length) return [];
  return (await deps.skills.list())
    .filter((skill) => {
      const haystack = `${skill.name} ${skill.description}`.toLowerCase();
      return needles.some((needle) => haystack.includes(needle) || needle.includes(haystack));
    })
    .map((skill) => ({ id: skill.id, name: skill.name, description: skill.description, status: skill.status, owner: skill.owner }));
}

export async function testingTasks(deps: Deps, user: User): Promise<SkillDetail[]> {
  const needle = user.email.toLowerCase();
  const found = (await deps.skills.list()).filter((skill) => {
    if (skill.status !== "mvp-review" && skill.status !== "mvp-complete") return false;
    const mine = skill.testers.find((item) => item.email.toLowerCase() === needle);
    return Boolean(mine) && !(mine!.status === "complete" && mine!.verdict.trim());
  });
  return Promise.all(found.map((skill) => detailFor(deps, skill, viewerOf(user))));
}

export async function createSkill(deps: Deps, user: User, input: SkillCreateRequest): Promise<SkillRecord> {
  if (!canDo(user.persona, "skill.create")) throw new HttpError(403, "forbidden", "Not allowed to create skills.");
  const name = requireSkillName(input.name);
  const records = await deps.skills.list();
  requireUniqueName(records, name);
  const { skillType, kind } = parseSkillType(input.skill_type, input.kind);
  const skill = newSkill(
    {
      name, owner: normalizeEmail(user.email), kind, document_type: input.document_type, description: input.description, sections: input.sections,
      department: input.department, instructions: input.instructions, skill_type: skillType, model: input.model, import_provenance: input.import_provenance ?? null,
    },
    records.map((record) => record.id),
    deps.now(),
  );
  await persistSkill(deps, skill, { writeKind: "manual_save", actor: user.email, messages: [] });
  await attachSession(deps, user, skill);
  return skill;
}

export async function getSkillDetail(deps: Deps, user: User, skillId: string): Promise<SkillDetail> {
  const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
  const viewer = viewerOf(user);
  requireVisible(skill, viewer);
  // The owner opening their skill resumes (or starts) its creation session.
  if (samePrincipal(skill.owner, user.email) && canDo(user.persona, "skill.create")) await attachSession(deps, user, skill);
  const filled = await backfilledOnRead(deps, user, skill, rowVersion);
  return detailFor(deps, filled.skill, viewer, filled.rowVersion);
}

// The owner's read fills in the metadata of up to a few files uploaded before it existed (fileMetadata.ts). The files
// are read and computed outside the skill's lock; the lock is then held for one reload and one write, which applies the
// result to the files whose bytes are unchanged, as a metadata-only write: no version bump, no change to status or
// authorship. Only the owner at the creator persona, as for the owner's session. Best effort: a skill whose lock is
// held is skipped for the next read, and a failure is logged by reason code only (never a file name) and never fails
// the read. Returns the record and the row version the read ends on, so the owner's row_version is current.
async function backfilledOnRead(deps: Deps, user: User, skill: SkillRecord, rowVersion: number): Promise<{ skill: SkillRecord; rowVersion: number }> {
  const unchanged = { skill, rowVersion };
  if (!canDo(user.persona, "skill.create") || !samePrincipal(skill.owner, user.email) || !skill.files.some(wantsMetadata)) return unchanged;
  try {
    const computed = await computeFileMetadata(deps, skill);
    if (!computed.length) return unchanged;
    return await withSkillLock(skill.id, async () => {
      const { skill: current, rowVersion: currentVersion } = await loadSkillCurrent(deps, skill.id);
      const next = applyFileMetadata(current, computed);
      if (!next) return { skill: current, rowVersion: currentVersion };
      const written = await persistSkill(deps, next, { writeKind: "file_metadata", actor: user.email, expectedRowVersion: currentVersion });
      return { skill: next, rowVersion: written };
    });
  } catch (error) {
    const busy = error instanceof HttpError && error.code === "skill_busy";
    if (!busy) console.error(JSON.stringify({ at: "skills/backfill", skillId: skill.id, reason: error instanceof HttpError ? error.code : "backfill_failed" }));
    return unchanged;
  }
}

// A section's sub skill link is an id when the skill is saved (DF-4); whether it names a usable sub skill is
// checked by each run.
function requireSubSkillLinks(sections: SkillUpdateRequest["sections"]): void {
  for (const section of sections ?? []) {
    const problem = subSkillLinkProblem(section.metadata);
    if (problem) throw new HttpError(422, "sub_skill_invalid", `Section "${section.name}": ${problem}.`);
  }
}

export async function updateSkill(deps: Deps, user: User, skillId: string, patch: SkillUpdateRequest): Promise<SkillRecord> {
  if (!canDo(user.persona, "skill.edit")) throw new HttpError(403, "not_owner", "Only the skill owner can edit this skill.");
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    if (!samePrincipal(skill.owner, user.email)) throw new HttpError(403, "not_owner", "Only the skill owner can edit this skill.");
    // Checked under the lock, before anything is read for the write or written: a stale edit changes nothing.
    if (patch.expected_row_version !== undefined && patch.expected_row_version !== rowVersion) {
      throw new HttpError(409, "stale_skill", "This skill changed since it was read. Reload it and try again.");
    }
    const fields: SkillUpdateRequest & { kind?: string } = { ...patch };
    if (patch.name !== undefined) {
      fields.name = requireSkillName(patch.name);
      requireUniqueName(await deps.skills.list(), fields.name, skill.id);
    }
    if (patch.skill_type !== undefined) {
      const parsed = parseSkillType(patch.skill_type, skill.kind);
      fields.skill_type = parsed.skillType;
      fields.kind = parsed.kind;
      const sections = patch.sections ?? skill.sections;
      if (parsed.skillType === "sub" && sections.some((section) => Boolean(section.metadata?.[SUB_SKILL_KEY]))) {
        throw new HttpError(409, "sub_skills_linked", "Remove the sub skills from its sections first: a sub skill does not hand its sections to others.");
      }
    }
    requireSubSkillLinks(patch.sections);
    if (skill.status === "published") throw new HttpError(409, "needs_new_version", NEEDS_NEW_VERSION);
    const next = applyUpdate(skill, fields);
    await takeSectionsBack(deps, skill, next);
    handSections(next);
    if (skillDefinitionChanged(skill, next)) next.version = bumpMinorVersion(next.version, next.status);
    next.missing_fields = missingRequired(next);
    await persistSkill(deps, next, { writeKind: "instruction_edit", actor: user.email, expectedRowVersion: rowVersion });
    return next;
  });
}

const linkOf = (section: { metadata?: Record<string, unknown> | null } | undefined): string => {
  const value = section?.metadata?.[SUB_SKILL_KEY];
  return typeof value === "string" ? value.trim() : "";
};

// A section whose sub skill link this update removes gets its details back from that sub skill (its expectation and
// rules as they stand), since handing the section over took them out of this skill. Found by name, else by place.
async function takeSectionsBack(deps: Deps, before: SkillRecord, next: SkillRecord): Promise<void> {
  for (const [index, section] of next.sections.entries()) {
    if (linkOf(section) || String(section.content ?? "").trim()) continue;
    const name = String(section.name ?? "").trim().toLowerCase();
    const was = (name && before.sections.find((item) => String(item.name ?? "").trim().toLowerCase() === name)) || before.sections[index];
    const subId = linkOf(was);
    if (!subId) continue;
    const sub = await deps.skills.get(subId);
    const expectation = sub ? subSkillExpectation(sub) : "";
    if (expectation) setSectionContent(next, index, `**Expectation:** ${expectation}`);
  }
}

// A new sub skill for one section of an orchestration skill, in that skill's package (subSkillPackage.ts): a draft
// of the owner's, starting from the section's own details, with a builder session of its own, and the section
// handed to it: its details move to the sub skill and leave this skill. The owner then writes it in Skill Studio
// like any skill, and it goes through MVP testing and review like any skill.
export async function createSectionSubSkill(deps: Deps, user: User, skillId: string, index: number): Promise<{ skill: SkillRecord; sub: SkillRecord; sessionId: string }> {
  if (!canDo(user.persona, "skill.create")) throw new HttpError(403, "forbidden", "Not allowed to create skills.");
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    requireOwner(skill, viewerOf(user));
    if (skill.skill_type === "sub") throw new HttpError(409, "not_orchestration", "A sub skill writes one section; it does not hand sections to other sub skills.");
    if (!PACKAGE_EDIT_STATUSES.has(skill.status)) {
      throw new HttpError(409, "package_locked", "This skill is with the Business Administrator or approved. Start a new version to change its sub skills.");
    }
    const section = skill.sections[index];
    const heading = String(section?.name ?? "").trim();
    if (!section || (!heading && !String(section.content ?? "").trim())) throw new HttpError(404, "section_not_found", "The skill has no section there.");
    const records = await deps.skills.list();
    const title = `${skill.name.trim() || "Skill"} - ${heading || `Section ${index + 1}`}`;
    let name = title;
    for (let n = 2; nameTaken(records, name); n++) name = `${title} (${n})`;
    const sub = newSkill(
      {
        name, owner: skill.owner, kind: "Section", skill_type: "sub", model: skill.model, department: skill.department,
        description: `Writes the "${heading || `Section ${index + 1}`}" section of ${skill.name.trim() || "its orchestration skill"}.`,
        sections: [{ name: heading || `Section ${index + 1}`, content: String(section.content ?? "") }],
      },
      records.map((record) => record.id),
      deps.now(),
    );
    sub.part_of = skill.id;
    await persistSkill(deps, sub, { writeKind: "manual_save", actor: user.email, messages: [] });
    const session = await attachSession(deps, user, sub);
    const next = structuredClone(skill);
    next.sections[index] = { ...section, metadata: { ...(section.metadata ?? {}), [SUB_SKILL_KEY]: sub.id } };
    handSections(next);
    if (skillDefinitionChanged(skill, next)) next.version = bumpMinorVersion(next.version, next.status);
    await persistSkill(deps, next, { writeKind: "instruction_edit", actor: user.email, expectedRowVersion: rowVersion });
    return { skill: next, sub, sessionId: session.id };
  });
}

export async function openNewSkillVersion(deps: Deps, user: User, skillId: string): Promise<SkillRecord> {
  if (!canDo(user.persona, "skill.create") && !canDo(user.persona, "skill.edit")) throw new HttpError(403, "forbidden", "Not allowed to update this skill.");
  // Load inside the lock, same as a chat turn: two Start new version clicks
  // would otherwise both read published and both write the same draft.
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    if (!samePrincipal(skill.owner, user.email)) throw new HttpError(403, "not_owner", "Only the skill owner can edit this skill.");
    const next = startNewVersion(skill, user.name, deps.now());
    await persistSkill(deps, next, { writeKind: "status_change", actor: user.name, expectedRowVersion: rowVersion });
    return next;
  });
}

export async function skillHistory(deps: Deps, user: User, skillId: string): Promise<SkillVersionSummary[]> {
  const skill = await loadSkill(deps, skillId);
  requireVisible(skill, viewerOf(user));
  return (await deps.skills.history(skillId)).map((row) => ({
    version: row.version, title: row.title, status: row.status, write_kind: row.write_kind, created_at: row.created_at?.toISOString() ?? "", created_by: row.created_by,
  }));
}

export async function restoreSkill(deps: Deps, user: User, skillId: string, version: number): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  requireOwner(skill, viewerOf(user));
  if (skill.status === "published") throw new HttpError(409, "published", RESTORE_WHILE_PUBLISHED);
  const wanted = (await deps.skills.history(skillId)).find((row) => row.version === version);
  if (!wanted) throw new HttpError(404, "no_such_version", `This skill has no version ${version}.`);
  const next = restoreVersion(skill, toJson(wanted.raw), version);
  // The restored files may be older ids over newer bytes: the template maps kept for the skill are read again.
  forgetSkillTemplateMaps(skillId);
  await persistSkill(deps, next, { writeKind: `restore_v${version}`, actor: user.email });
  return next;
}

// Swap the skill's id and its workspace prefix. Used once, on first save,
// when the draft slug becomes the final id.
export async function renameSkillId(deps: Deps, skill: SkillRecord, newId: string, messages: SkillMessage[]): Promise<SkillRecord> {
  const oldId = skill.id;
  if (oldId === newId) return skill;
  await deps.objects.movePrefix(skillPrefix(oldId), skillPrefix(newId));
  const renamed: SkillRecord = { ...skill, id: newId };
  // A retry after a crash between the move above and the append below reads
  // messages from the now-empty old prefix; re-read from the moved (new) prefix
  // so the retry re-renders the moved chat instead of overwriting it with [].
  if (messages.length === 0) messages = await deps.skills.messages(newId);
  // The re-render fixes the moved skill.md's front matter, which still carries the old id.
  await deps.skills.append(renamed, messages, { writeKind: "rename", createdBy: renamed.owner });
  await deps.skills.tombstone({ ...skill, id: oldId }, { writeKind: "rename", createdBy: renamed.owner });
  for (const session of await deps.sessions.listFor(renamed.owner)) {
    if (session.skillId === oldId) await deps.sessions.append({ ...session, skillId: newId });
  }
  // The sub skills made for its sections follow it to the new id.
  for (const sub of await deps.skills.list()) {
    if (sub.part_of === oldId) await persistSkill(deps, { ...sub, part_of: newId }, { writeKind: "manual_save", actor: renamed.owner });
  }
  return renamed;
}

export async function commitReusableDraft(deps: Deps, skill: SkillRecord, user: User, payload: SkillUpdateRequest = {}): Promise<SkillRecord> {
  const records = await deps.skills.list();
  let messages = await deps.skills.messages(skill.id);
  const name = requireSkillName(payload.name ?? skill.name);
  const { skillType, kind } = parseSkillType(payload.skill_type ?? skill.skill_type, skill.kind);
  const description = payload.description ?? skill.description;
  requireCompleteDefinition(records, { id: skill.id, name, description, skill_type: skillType });
  requireSubSkillLinks(payload.sections);
  let next = applyUpdate(skill, {
    name, document_type: payload.document_type, description: payload.description, sections: payload.sections, department: payload.department,
    instructions: payload.instructions, guardrails: payload.guardrails, criteria: payload.criteria, skill_type: skillType, kind, restrict_sources: payload.restrict_sources, model: payload.model,
  });
  next.status = "draft";
  next.owner = normalizeEmail(user.email);
  next.version = bumpMinorVersion(next.version, next.status);
  next.missing_fields = missingRequired(next);
  // A skill still carrying the auto-generated "untitled-skill-N" id gets a slug
  // of its real name, so the URL matches the display name.
  if (next.id.startsWith("untitled-skill-") || next.id === "untitled") {
    const newId = uniqueId(slugify(name), records.map((record) => record.id).filter((id) => id !== next.id));
    next = await renameSkillId(deps, next, newId, messages);
    // renameSkillId may have re-read messages from the moved prefix (a crash-retry);
    // pick up whatever it settled on so the write below doesn't re-overwrite with the stale pre-rename snapshot.
    messages = await deps.skills.messages(next.id);
  }
  await persistSkill(deps, next, { writeKind: "manual_save", actor: user.email, messages });
  await recordRevision(deps.objects, next, messages, deps.now());
  return next;
}

// Read-only, and deliberately separate from the field-presence validation in
// validate.ts: this answers "is there enough here to draft from", not "are
// the required fields present". The same visibility rule as GET /{skillId} -
// a gap report describes the skill's contents, so read-only is not the same
// as public.
export async function skillReadinessReport(deps: Deps, user: User, skillId: string): Promise<SkillReadiness> {
  const skill = await loadSkill(deps, skillId);
  requireVisible(skill, viewerOf(user));
  await warmTemplateMapping(deps.objects, skill);
  return { ...readinessOf(skill, await deps.skills.messages(skillId)), enforced: deps.config.readinessEnforced };
}

// The most decisions one skill's ledger holds. Far above what a person makes
// by hand; past it the ledger is refused rather than grown without bound.
export const MAX_INTAKE_DECISIONS = 500;

// Record one of the colleague's intake decisions ("this document type has no
// template", "leave out the output example") and return the state it gives.
// Owner only, like any change to the skill. Append-only: an earlier decision on
// the item stays in the ledger and the latest one wins (lib/intake.ts). Not a
// definition change, so the version is not stepped.
// The items whose proposal is one concrete value the record can take. The others (purpose, sections, rules, sources)
// are drafts the colleague works out in the chat, so "confirmed" is not an answer to them here.
const ACCEPTABLE_PROPOSALS: readonly string[] = ["document_type", "name", "template", "output_example", "guardrails"];

// Accepting a proposal applies it to the record, in the same locked write as the decision. The value is read from the
// intake state as it is now, never from the client. The guardrails take no value: the standard rules are the default.
async function applyAcceptedProposal(deps: Deps, skill: SkillRecord, item: IntakeItemId, state: IntakeState): Promise<SkillRecord> {
  // With a Word template bound, the outline proposes the mapping of its sections to the template's headings: accepting
  // it stores each section's place (skills/intake.ts confirmTemplateMapping). Any other outline is drafted in the chat.
  if (item === "outline" && state.items.find((entry) => entry.id === "outline")?.status === "proposed") return confirmTemplateMapping(deps.objects, skill);
  if (!ACCEPTABLE_PROPOSALS.includes(item)) {
    throw new HttpError(422, "intake_decision_invalid", `Accept the proposal for ${item} in the chat: it is a draft to work out with the Skill Builder, not a single value.`);
  }
  if (item === "guardrails") return skill;
  if ((item === "template" || item === "output_example") && skill.skill_type === "sub") {
    throw new HttpError(422, "intake_decision_invalid", "A sub skill is written from the chat and takes no template or example file.");
  }
  const value = state.items.find((entry) => entry.id === item)?.proposal?.value.trim() ?? "";
  if (!value) throw new HttpError(422, "intake_decision_invalid", `There is no proposal for ${item} to accept yet.`);
  if (item === "document_type") return { ...skill, document_type: value };
  if (item === "name") {
    requireUniqueName(await deps.skills.list(), value, skill.id);
    return { ...skill, name: value };
  }
  const file = skill.files.find((entry) => entry.name === value && entry.stage !== "testing");
  if (!file) throw new HttpError(404, "file_not_found", "File not found.");
  return withFileKind(skill, file.id, item === "output_example" ? "training" : "template");
}

// One intake decision applied to a skill, unsaved: the decision checked against the item, the proposal applied on
// "confirmed" (the template mapping included, through confirmTemplateMapping), and the ledger entry appended. The
// checklist's route (recordIntakeDecision) and the chat (a yes to the Builder's mapping question, skill-sessions/chat.ts)
// both decide through it, so the two record the same thing. The caller warms the template mapping and saves.
export async function applyIntakeDecision(
  deps: Deps,
  skill: SkillRecord,
  input: SkillIntakeDecisionRequest,
  by: string,
  messages: readonly SkillMessage[],
): Promise<SkillRecord> {
  if (!allowedDecisions(input.item).includes(input.decision)) {
    throw new HttpError(422, "intake_decision_invalid", `"${input.decision}" does not settle ${input.item}. It takes: ${allowedDecisions(input.item).join(", ")}.`);
  }
  const ledger = skill.intake_ledger ?? [];
  if (ledger.length >= MAX_INTAKE_DECISIONS) throw new HttpError(409, "intake_ledger_full", "This skill has recorded too many intake decisions.");
  // "confirmed" takes the proposal as the record's value; any other decision leaves the record alone.
  const accepted = input.decision === "confirmed" ? await applyAcceptedProposal(deps, skill, input.item, intakeOf(skill, messages)) : skill;
  const entry = { item: input.item, decision: input.decision, by: normalizeEmail(by), at: deps.now().toISOString(), ...(input.turn === undefined ? {} : { turn: input.turn }) };
  return { ...accepted, intake_ledger: [...ledger, entry] };
}

export async function recordIntakeDecision(deps: Deps, user: User, skillId: string, input: SkillIntakeDecisionRequest): Promise<IntakeState> {
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    requireOwner(skill, viewerOf(user));
    if (skill.status === "published") throw new HttpError(409, "needs_new_version", NEEDS_NEW_VERSION);
    // An invalid decision is refused before the template is read, so it costs no read and a store error cannot mask it.
    if (!allowedDecisions(input.item).includes(input.decision)) {
      throw new HttpError(422, "intake_decision_invalid", `"${input.decision}" does not settle ${input.item}. It takes: ${allowedDecisions(input.item).join(", ")}.`);
    }
    await warmTemplateMapping(deps.objects, skill);
    const next = await applyIntakeDecision(deps, skill, input, user.email, await deps.skills.messages(skillId));
    await persistSkill(deps, next, { writeKind: "intake_decision", actor: user.email, expectedRowVersion: rowVersion });
    // The record may now bind a template the warm-up above never saw; read it so this state agrees with the next read.
    // The write has committed, so a store error here must not fail the call (a retry would record the decision twice).
    try {
      await warmTemplateMapping(deps.objects, next);
    } catch (error) {
      console.warn(JSON.stringify({ at: "skills/service.recordIntakeDecision", skillId, warmUp: "failed", error: error instanceof Error ? error.name : "unknown" }));
    }
    return intakeOf(next, await deps.skills.messages(skillId));
  });
}

export async function submitSkillForReview(deps: Deps, user: User, skillId: string): Promise<SkillRecord> {
  if (!canDo(user.persona, "skill.create")) throw new HttpError(403, "forbidden", "Not allowed to submit skills.");
  const skill = await loadSkill(deps, skillId);
  if (!samePrincipal(skill.owner, user.email)) throw new HttpError(403, "not_owner", "Only the skill owner can submit this skill.");
  await warmTemplateMapping(deps.objects, skill);
  // Only a draft is gated: any other status is refused by submitSkill as before (not_draft).
  if (skill.status === "draft") requireReadyForReview(deps.config, skill, await deps.skills.messages(skill.id));
  const next = submitSkill(skill, user.name, deps.now());
  await persistSkill(deps, next, { writeKind: "status_change", actor: user.name });
  return next;
}

export async function decide(deps: Deps, user: User, skillId: string, decision: string): Promise<SkillRecord> {
  if (!canDo(user.persona, "skill.publish")) throw new HttpError(403, "forbidden", "Not allowed to publish skills.");
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    const next = decideSkill(skill, decision, user.name, deps.now());
    if (next.status === "published") {
      // The Word template this version renders real documents with, its bytes copied under the version (B10), before
      // anything is approved: a copy that cannot be written refuses the publish and changes nothing.
      next.template_pins = await pinTemplate(deps.objects, next, deps.now()).catch(() => {
        throw new HttpError(503, "template_pin_failed", "The skill's template could not be kept with this version, so the skill was not published. Try again.");
      });
      // The sub skills in its package are approved with it; then real documents use the sub skill versions
      // published as of this approval (DF-4).
      for (const sub of await packageMembers(deps.skills, next)) {
        const approved = approvedWithPackage(sub, next, user.name, deps.now());
        if (approved) await persistSkill(deps, approved, { writeKind: "status_change", actor: user.name });
      }
      next.sub_skill_pins = await pinSubSkills(deps.skills, next);
    }
    await persistSkill(deps, next, { writeKind: "status_change", actor: user.name, expectedRowVersion: rowVersion });
    await notifySkillCreator(deps, next, user.name, decision);
    return next;
  });
}

export async function assignSkillTesters(deps: Deps, user: User, skillId: string, emails: string[]): Promise<SkillRecord> {
  let skill = await loadSkill(deps, skillId);
  requireOwner(skill, viewerOf(user));
  if (!emails.length) throw new HttpError(422, "no_testers_chosen", "Choose at least one tester.");
  await warmTemplateMapping(deps.objects, skill);
  // The gate reads the chat as the page does (skills/readiness.ts); a skill in any other status is refused by
  // assignTesters as before.
  const messages = await deps.skills.messages(skill.id);
  if (skill.status === "draft" || skill.status === "rejected") requireReadyForReview(deps.config, skill, messages);
  if (skill.status === "draft") {
    const records = await deps.skills.list();
    const filled = fillMissingDefinition(skill, messages, (name) => Boolean(nameTaken(records, name, skill.id)));
    requireCompleteDefinition(records, { id: filled.id, name: filled.name, description: filled.description, skill_type: filled.skill_type }, "sending it for review");
    skill = await commitReusableDraft(deps, filled, user);
  }
  const users: { email: string; name: string }[] = [];
  for (const email of emails) {
    const account = await deps.users.get(email);
    if (!account) throw new HttpError(404, "unknown_tester", `No user matches ${email}.`);
    users.push({ email: account.email, name: account.name });
  }
  const { skill: next, newcomers } = assignTesters(skill, users, user.name, deps.now());
  await persistSkill(deps, next, { writeKind: "tester_assign", actor: user.name });
  await notifyTestersAssigned(deps, next, newcomers, user.name);
  return next;
}

export async function completeSkillTest(deps: Deps, user: User, skillId: string, verdict: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  const next = completeTest(skill, user.email, verdict, deps.now());
  await persistSkill(deps, next, { writeKind: "tester_complete", actor: user.email });
  await notifyTestingComplete(deps, next, user.name, verdict.trim());
  return next;
}

export async function recordSkillVerdict(deps: Deps, user: User, skillId: string, verdict: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  const next = recordVerdict(skill, user.email, verdict, deps.now());
  await persistSkill(deps, next, { writeKind: "tester_complete", actor: user.email });
  await notifyVerdict(deps, next, user.name, verdict.trim());
  return next;
}

export async function submitSkillForPublication(deps: Deps, user: User, skillId: string, documentId: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  requireOwner(skill, viewerOf(user));
  const next = submitForPublication(skill, user.name, documentId, deps.now());
  await persistSkill(deps, next, { writeKind: "status_change", actor: user.name });
  await notifySkillForPublication(deps, next, user.name);
  return next;
}

export async function commentOnSkill(deps: Deps, user: User, skillId: string, input: SkillCommentRequest): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  if (!isTester(skill, user.email)) throw new HttpError(403, "not_tester", "Only an assigned tester can comment on a generated document.");
  if (input.parent_id.trim()) throw new HttpError(422, "comment_parent", "Respond from the comment you are answering.");
  // Each tester comments only on the test documents they generated, so testers stay independent (DF-12, decided
  // on DF-406 2026-10-06). Any other document is refused exactly as an unknown id is, so a refusal never
  // tells a tester that another tester's document exists.
  const target = skill.iterations.find((item) => item.id === input.iteration_id.trim());
  if (target && roleOn(skill, viewerOf(user)) === "tester" && !generatedByTester(target, user)) {
    throw new HttpError(422, "unknown_iteration", "That generated document was not found.");
  }
  const body = input.body.trim();
  if (!body) throw new HttpError(422, "comment_required", "Comment text is required.");
  const { skill: next, documentIndex } = addComment(skill, user, { body, iterationId: input.iteration_id, page: input.page, section: input.section, sectionId: input.section_id }, deps.now());
  await persistSkill(deps, next, { writeKind: "comment", actor: user.email });
  await notifyFeedback(deps, next, user, { document: documentIndex, page: input.page, section: next.comments.at(-1)!.section });
  return next;
}

export async function replyToSkillComment(deps: Deps, user: User, skillId: string, commentId: string, body: string, status: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  requireOwner(skill, viewerOf(user));
  const { skill: next, root } = replyToComment(skill, user, commentId, body, status, deps.now());
  await persistSkill(deps, next, { writeKind: "comment", actor: user.email });
  await notifyCommentReply(deps, next, root, user, status);
  return next;
}

export async function setSkillCommentStatus(deps: Deps, user: User, skillId: string, commentId: string, status: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  requireOwner(skill, viewerOf(user));
  const next = setCommentStatus(skill, commentId, status);
  await persistSkill(deps, next, { writeKind: "comment" });
  return next;
}

export async function uploadSkillFile(deps: Deps, user: User, skillId: string, form: FormData): Promise<SkillRecord> {
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(422, "invalid_request", "Attach a file.", [{ path: "file", message: "Attach a file." }]);
  const data = new Uint8Array(await file.arrayBuffer());
  const kind = String(form.get("kind") ?? "reference");
  const onConflict = String(form.get("on_conflict") ?? "cancel");
  // Under the skill's lock, so two uploads cannot resolve the same stored name from one snapshot.
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    let stage = String(form.get("stage") ?? "creation");
    const testerKind = kind === "test-result" || kind in TESTER_INPUT_KINDS;
    const testerUpload = testerKind && isTester(skill, user.email);
    if (!testerUpload) requireOwner(skill, viewerOf(user));
    if (testerUpload || kind in TESTER_INPUT_KINDS) stage = "testing";
    if (!testerUpload && skill.status === "published") throw new HttpError(409, "needs_new_version", NEEDS_NEW_VERSION);
    // An owner who is also listed as a tester keeps the owner's full conflict rules.
    const restricted = testerUpload && roleOn(skill, viewerOf(user)) !== "owner";
    // A kind the creator picked themselves is kept from the chat's guesses (skill-sessions/sources.ts applyFileRoles).
    const kindChosen = !testerUpload && form.get("kind_chosen") === "1";
    const next = await addFile(deps, skill, { filename: file.name, data, kind, stage, uploadedBy: user.email, onConflict, testerEmail: restricted ? user.email : undefined, kindChosen });
    if (!testerUpload) next.version = bumpMinorVersion(next.version, next.status);
    await persistSkill(deps, next, { writeKind: "file_upload", actor: user.email, expectedRowVersion: rowVersion });
    return next;
  });
}

export async function removeSkillFile(deps: Deps, user: User, skillId: string, fileId: string): Promise<SkillRecord> {
  const skill = await loadSkill(deps, skillId);
  const meta = skill.files.find((item) => item.id === fileId);
  if (!meta) {
    requireOwner(skill, viewerOf(user));
    throw new HttpError(404, "file_not_found", "File not found.");
  }
  const ownResult = isTester(skill, user.email) && meta.stage === "testing" && meta.uploaded_by.toLowerCase() === user.email.toLowerCase();
  if (!ownResult) requireOwner(skill, viewerOf(user));
  if (!ownResult && skill.status === "published") throw new HttpError(409, "needs_new_version", NEEDS_NEW_VERSION);
  const next = await removeFile(deps, skill, fileId);
  if (!ownResult) next.version = bumpMinorVersion(next.version, next.status);
  await persistSkill(deps, next, { writeKind: "file_remove" });
  return next;
}

// The record with one file given a role and the stage that role belongs to. A creator's file so re-roled was chosen
// by them, so the chat's guesses leave it alone from then on (skill-sessions/sources.ts applyFileRoles).
function withFileKind(skill: SkillRecord, fileId: string, kind: SkillFileKindRequest["kind"]): SkillRecord {
  const next = structuredClone(skill);
  const file = next.files.find((item) => item.id === fileId)!;
  Object.assign(file, { kind, stage: stageOfKind(kind), ...(file.stage !== "testing" ? { kind_chosen: true } : {}) });
  return next;
}

// The stage a role belongs to: the creator's roles by their table, a tester's own documents at "testing".
const stageOfKind = (kind: SkillFileKindRequest["kind"]): string => (kind in OWNER_FILE_KINDS ? OWNER_FILE_KINDS[kind as keyof typeof OWNER_FILE_KINDS] : "testing");

// Change a file's role without touching its bytes or the skill's version. The owner changes any creator file; a
// tester only their own testing files, and only to a tester role. Same rules as removing a file otherwise.
export async function setSkillFileKind(deps: Deps, user: User, skillId: string, fileId: string, input: SkillFileKindRequest): Promise<SkillRecord> {
  return withSkillLock(skillId, async () => {
    const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
    const meta = skill.files.find((item) => item.id === fileId);
    if (!meta) {
      requireOwner(skill, viewerOf(user));
      throw new HttpError(404, "file_not_found", "File not found.");
    }
    const ownResult = isTester(skill, user.email) && meta.stage === "testing" && meta.uploaded_by.toLowerCase() === user.email.toLowerCase();
    if (!ownResult) requireOwner(skill, viewerOf(user));
    if (!ownResult && skill.status === "published") throw new HttpError(409, "needs_new_version", NEEDS_NEW_VERSION);
    const testerKind = (TESTER_FILE_KINDS as readonly string[]).includes(input.kind);
    if (!ownResult && meta.stage === "testing") throw new HttpError(422, "file_kind_not_allowed", "A tester's document keeps its tester role.");
    if (ownResult !== testerKind) {
      throw new HttpError(422, "file_kind_not_allowed", ownResult ? "A test document keeps a tester role." : "A creator document takes one of the creator roles.");
    }
    const stage = stageOfKind(input.kind);
    if (input.stage && input.stage !== stage) throw new HttpError(422, "file_stage_mismatch", `A ${input.kind} file belongs to the ${stage} stage.`);
    // A spreadsheet is never the template, whoever asks; the selector is told why (files.ts refuseSpreadsheetTemplate).
    refuseSpreadsheetTemplate(input.kind, meta.name);
    if (meta.kind === input.kind && meta.stage === stage) return skill;
    const next = withFileKind(skill, fileId, input.kind);
    await persistSkill(deps, next, { writeKind: "file_kind", actor: user.email, expectedRowVersion: rowVersion });
    return next;
  });
}

export async function downloadSkillFile(deps: Deps, user: User, skillId: string, fileId: string): Promise<{ name: string; data: Buffer }> {
  const skill = await loadSkill(deps, skillId);
  const viewer = viewerOf(user);
  // Same role rules as the detail view: the owner and a reviewing business
  // administrator may fetch any file; an assigned tester only their test
  // material; anyone else (other personas included) nothing.
  const role = roleOn(skill, viewer);
  const allowed = role === "owner" || role === "tester" || role === "reviewer";
  if (!allowed) throw new HttpError(403, "file_not_visible", "Not allowed to view this file.");
  const meta = skill.files.find((item) => item.id === fileId);
  const missing = new HttpError(404, "file_not_found", "File not found.");
  if (!meta || (role === "tester" && !visibleToTester(meta, user.email))) throw missing;
  const data = await fileBytes(deps.objects, skill.id, meta);
  if (data === null) throw missing;
  return { name: meta.name, data };
}

// An assigned SME testing a skill still under MVP review, not the owner, runs
// with their own test inputs and never touches the skill's saved recipe;
// anyone else (including the owner) must own the skill outright.
//
// Holds the skill's lock (withSkillLock - the same one a chat turn takes,
// see postSessionMessage) and loads the skill inside it, so an iteration
// started during a chat turn on the same skill is refused with 409
// skill_busy instead of racing SkillsStore.append's version read.
//
// With AGENTS_URL configured, the document agents write it from the draft skill's sections (skills/sample.ts),
// whatever its input documents are: each is handled on its own there, and none sends the run to the model path. A
// run that names sections regenerates only those. Without it, the model path writes it in one call, as before, and
// a run that names sections is refused rather than regenerating the whole document.
export async function runIteration(deps: Deps, user: User, skillId: string, body: SkillIterationRequest, agents: Omit<SampleIterationOptions, "principal"> = {}): Promise<SkillRecord> {
  return withSkillLock(skillId, () => runIterationLocked(deps, user, skillId, body, agents));
}

// The chat written with the new iteration, from the record as the run left it (a run from the Builder chat adds its
// line, skill-sessions/run.ts); without it the stored chat is kept as it is.
export type IterationMessages = (next: SkillRecord) => Promise<SkillMessage[]>;

// For a caller that already holds the skill's lock (skill-sessions/run.ts); everyone else calls runIteration.
export async function runIterationLocked(
  deps: Deps,
  user: User,
  skillId: string,
  body: SkillIterationRequest,
  agents: Omit<SampleIterationOptions, "principal">,
  messagesFor?: IterationMessages,
): Promise<SkillRecord> {
  const { skill, rowVersion } = await loadSkillCurrent(deps, skillId);
  const viewer = viewerOf(user);
  // The same rule as a sample's caller (agents/request.ts sampleCaller and TESTING_STATUSES).
  const testerRun = isTester(skill, user.email) && TESTING_STATUSES.has(skill.status) && !samePrincipal(skill.owner, user.email);
  if (!testerRun) requireOwner(skill, viewer);
  const tester = testerRun ? { email: user.email, name: user.name } : undefined;
  const baseUrl = agents.baseUrl ?? sampleAgentsUrl();
  const useAgents = !body.output && Boolean(baseUrl || agents.client);
  // With the agents configured, every input document must be in storage before the run; a missing one is refused
  // by name (test_source_missing), a video or an unsupported type included.
  // Only the chosen ones when the run chose its input documents (unknown_input_file for a name that is not one).
  if (useAgents) await requireInputsStored(deps.objects, skill, tester?.email ?? "", runInputSelection(skill, tester?.email ?? "", body));
  if (!useAgents && (body.section_ids ?? []).length) {
    throw new HttpError(409, "regenerate_needs_agents", "Regenerating some sections needs the document agents, which are not configured here. Generate the whole document instead.");
  }
  if (!useAgents && (body.input_files ?? []).length) {
    throw new HttpError(409, "input_files_need_agents", "Choosing the input documents needs the document agents, which are not configured here. Run on all of them instead.");
  }
  if ((body.template ?? "").trim()) chosenTemplate(skill, tester?.email ?? "", body.template);
  // A section the skill hands to a sub skill is written from it, on either path; a broken link is refused here.
  const run = body.output ? body : { ...body, subSkills: await resolveSubSkills(deps.skills, skill, { test: true }) };
  const next = useAgents
    ? await addSampleIteration(deps, skill, run, tester, { ...agents, ...(baseUrl ? { baseUrl } : {}), principal: user })
    : await addIteration(deps, skill, run, tester);
  const messages = messagesFor ? await messagesFor(next) : undefined;
  await persistSkill(deps, next, { writeKind: "iteration", actor: tester?.email ?? next.owner, expectedRowVersion: rowVersion, messages });
  await writeExample(deps.objects, next, next.iterations.at(-1)!.output);
  return next;
}
