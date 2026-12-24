import { canDo, canPage } from "../auth/rbac";
import { HttpError } from "../errors";
import { TESTER_INPUT_KINDS, type SkillDetail, type SkillFile, type SkillIteration, type SkillMessage, type SkillRecord, type SkillSummary, type TurnBuild, type TurnBuildSummary } from "../../shared/api/skills";
import { skillRoleOf, type SkillRole } from "../../lib/skillRole";
import { withoutSampleContent, withVisibleFigures, withVisibleSources } from "../../lib/sampleRun";

const NO_FILES: ReadonlySet<string> = new Set();
import { isOpen } from "../../lib/intake";
import { intakeOf } from "./intake";
import { isTester, samePrincipal, testerDocumentModel, testingPassed } from "./lifecycle";
import { artifactName, renderMarkdown, withoutDocumentList } from "./workspace";

export interface Viewer {
  email: string;
  name: string;
  persona: string;
}

export function canViewSkill(skill: SkillRecord, viewer: Viewer): boolean {
  if (viewer.persona === "business-admin") return true;
  if (samePrincipal(skill.owner, viewer.email)) return true;
  if (isTester(skill, viewer.email)) return true;
  // Administrators manage accounts, not skills: they see one only as an
  // assigned tester. DF-90 (compliance tracking 11265980, Master CRS
  // the compliance requirement) confirmed the persona hierarchy is governance ordering (who
  // requests/approves a role) rather than literal permission inheritance -
  // System Administrator does not also pick up every lower persona's
  // entitlements. Decided 2026-10-03; see docs/df-90-rbac-personas-plan.md.
  return skill.status === "published" && canPage(viewer.persona, "skill");
}

// Deliberately identical wherever it is raised: a refusal that varied by
// endpoint would tell the caller which of them had found the skill.
export function requireVisible(skill: SkillRecord, viewer: Viewer): void {
  if (!canViewSkill(skill, viewer)) throw new HttpError(403, "skill_not_visible", "Not allowed to view this skill.");
}

export function requireOwner(skill: SkillRecord, viewer: Viewer): void {
  if (!canDo(viewer.persona, "skill.create") || !samePrincipal(skill.owner, viewer.email)) {
    throw new HttpError(403, "not_owner", "Only the skill owner can change this skill.");
  }
}

// The viewer's role on THIS skill, decided by their relationship to it and
// never by persona alone: a business administrator or a skill creator who is
// the assigned tester of someone else's skill is a tester here.
//   owner    - the skill's owner (even when also listed as a tester): full view.
//   tester   - an assigned tester who is not the owner: test material only.
//   reviewer - a business administrator who neither owns nor tests it. The
//              existing restricted reviewer/governance view: every iteration's
//              output is blanked except the publication document.
//   other    - anyone else (for example a document creator picking a published
//              skill): the skill itself, without the creator's files or chat.
export type { SkillRole };

export function roleOn(skill: SkillRecord, viewer: Viewer): SkillRole {
  return skillRoleOf(skill, viewer);
}

export function smeOnly(skill: SkillRecord, viewer: Viewer): boolean {
  return roleOn(skill, viewer) === "tester";
}

// A Business Administrator reviewing someone else's skill, not as one of its SMEs.
export function reviewerOnly(skill: SkillRecord, viewer: Viewer): boolean {
  return roleOn(skill, viewer) === "reviewer";
}

export function visibleToTester(file: SkillFile, email: string): boolean {
  if (file.stage !== "testing") return false;
  if (file.kind in TESTER_INPUT_KINDS) return file.uploaded_by.toLowerCase() === email.toLowerCase();
  return true;
}

// Whether the tester generated this test document.
export function generatedByTester(item: SkillIteration, viewer: Pick<Viewer, "email" | "name">): boolean {
  const byEmail = (item as { generated_by_email?: string }).generated_by_email?.trim().toLowerCase();
  if (byEmail) return byEmail === viewer.email.trim().toLowerCase();
  const byName = item.generated_by.trim().toLowerCase();
  return Boolean(byName) && byName === viewer.name.trim().toLowerCase();
}

// The test documents a tester sees: only their own. Never the creator's or another tester's (business decision,
// 2026-10-09). A tester comments only on their own (generatedByTester).
export function iterationVisibleToTester(item: SkillIteration, viewer: Pick<Viewer, "email" | "name">): boolean {
  return generatedByTester(item, viewer);
}

export interface DetailOptions {
  // The configured document model, for tester_model when the creator has no model-path test document.
  documentModel?: string;
}

const countLines = (text: string): number => text.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#")).length;

// A build kept on a reply, as the browser sees it: counts, headings, model and prompt version, never the text.
export function buildSummaryOf(build: TurnBuild): TurnBuildSummary {
  return {
    sections: build.sections.length,
    headings: build.sections.map((section) => section.name),
    rules: countLines(build.instructions),
    guardrails: countLines(build.guardrails),
    author_questions: build.structuring_questions.length,
    model: build.model,
    prompt_version: build.prompt_version,
  };
}

// The chat as the API returns it: a build a reply keeps for its acceptance (skill-sessions/chat.ts applyBuild) stays in
// the record and is replaced by its summary, so the build's text never reaches the browser.
export function clientMessages(messages: readonly SkillMessage[]): SkillMessage[] {
  return messages.map((message) => {
    if (!message.suggestions?.some((item) => item.build)) return message;
    const suggestions = message.suggestions.map(({ build, ...item }) => (build ? { ...item, build_summary: buildSummaryOf(build) } : item));
    return { ...message, suggestions };
  });
}

export function toDetail(skill: SkillRecord, messages: SkillMessage[], sessionId: string, viewer?: Viewer, options: DetailOptions = {}): SkillDetail {
  const intake = intakeOf(skill, messages);
  const detail: SkillDetail = {
    ...skill,
    messages: clientMessages(messages),
    session_id: sessionId,
    skill_markdown: skill.skill_markdown.trim() ? renderMarkdown(skill) : "",
    artifact_name: artifactName(skill),
    intake_missing: intake.items.filter(isOpen).map((item) => item.label),
    intake,
    tester_model: testerDocumentModel(skill, options.documentModel ?? ""),
    // Filled by service.ts detailFor, which reads the other skills.
    sub_skill_package: [],
    package_of_name: "",
  };
  if (!viewer) return detail;
  // Tester feedback, the revisions made from it and the chat summary that recounts them are the creator's: a tester
  // (DF-12, blind testing) or anyone with no role on the skill sees none of them. Nor the intake state, its
  // ledger or the open-item labels derived from them, which name the creator's files and decisions.
  if (smeOnly(skill, viewer) || roleOn(skill, viewer) === "other") {
    Object.assign(detail, { feedback_revisions: undefined, conversation_summary: "", intake: undefined, intake_ledger: undefined, intake_missing: [] });
  }
  if (smeOnly(skill, viewer)) {
    const files = detail.files.filter((item) => visibleToTester(item, viewer.email));
    const names = new Set(files.map((item) => item.name));
    const email = viewer.email.toLowerCase();
    const iterations = detail.iterations.filter((item) => iterationVisibleToTester(item, viewer));
    // Comments only on the tester's own documents, or threads the tester started: never another tester's comment,
    // even one left on the creator's document by an earlier build.
    const ownIds = new Set(iterations.filter((item) => generatedByTester(item, viewer)).map((item) => item.id));
    const ownThreads = new Set(detail.comments.filter((item) => !item.parent_id && item.author_email.toLowerCase() === email).map((item) => item.id));
    const visibleComment = (item: SkillDetail["comments"][number]) =>
      item.author_email.toLowerCase() === email || ownIds.has(item.iteration_id) || (Boolean(item.parent_id) && ownThreads.has(item.parent_id));
    return {
      ...detail,
      files,
      messages: [],
      // The creator's documents never reach a tester: not the document attached to the publication request, nor
      // any other of the creator's test documents (iterationVisibleToTester), nor the creator's files (above).
      publication_document: "",
      // A test document's sections only on their own runs, and there a creator's file is named only as a skill
      // document (lib/sampleRun.ts). The owner's runs keep their page view, as before, without their sections.
      iterations: iterations.map((item) => {
        const listed = {
          ...item,
          input_files: item.input_files.filter((fileName) => names.has(fileName)),
          template: item.template && names.has(item.template) ? item.template : undefined,
        };
        const own = (item as { generated_by_email?: string }).generated_by_email?.trim().toLowerCase() === email;
        return withVisibleSources(own ? listed : withoutSampleContent(listed), names, skill.id);
      }),
      comments: detail.comments.filter(visibleComment),
      skill_markdown: withoutDocumentList(detail.skill_markdown),
      session_id: "",
    };
  }
  if (roleOn(skill, viewer) === "other") {
    // No files, chat or session, and no names of the creator's documents.
    return {
      ...detail,
      files: [],
      messages: [],
      // A test document's sections, sources, answers and file names are the creator's working material.
      iterations: detail.iterations.map((item) => withoutSampleContent({ ...item, input_files: [], template: undefined, output: withVisibleFigures(item.output, NO_FILES) })),
      skill_markdown: withoutDocumentList(detail.skill_markdown),
      session_id: "",
    };
  }
  if (reviewerOnly(skill, viewer)) {
    // The reviewer reads only the test document the creator attached; the other
    // documents stay listed, without their text, so counts and comment places add up.
    // A blanked document's sections go with its page view.
    return {
      ...detail,
      iterations: detail.iterations.map((item) => (item.id === detail.publication_document ? item : withoutSampleContent({ ...item, output: "" }))),
    };
  }
  return detail;
}

export function summary(skill: SkillRecord): SkillSummary {
  return { id: skill.id, name: skill.name, meta: `${skill.kind} · ${skill.owner}`, status: skill.status, blocked: skill.suite_allowed === false, testing_passed: testingPassed(skill), returned_by: "", skill_type: skill.skill_type };
}
