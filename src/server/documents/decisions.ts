import {
  OPTION_LABELS,
  decisionsView,
  type Decision,
  type DecisionOptionId,
  type DecisionRecord,
  type DecisionSection,
  type DecisionsView,
} from "../../lib/decisions";
import { DECISION_OPTIONS } from "../../lib/decisionRecords";
import { affectedSections, changedInputKeys, inputsFor, mergeAnswers, type StoredAnswers } from "../../lib/questions";
import { store, unitsForDoc, upsertUnit } from "../../lib/store";
import type { Unit } from "../../lib/types";
import type { SkillRecord } from "../../shared/api/skills";
import { LIMITS } from "../agents/contract";
import { authorNeeds, checkedInputs, skillOutline } from "../agents/request";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { withDocumentLock } from "../locks";
import type { DocumentAudit, DocumentRecord } from "./store";
import { saveUnits } from "./units";

// The decisions a draft leaves its author (lib/decisions.ts), read for a document and answered by the author.
//
// DECIDED: the answers are stored on the document's row, as a `decisions` member of the same JSON the author's
// answers live in (document_versions.inputs), keyed by decision (reason + section): no new column, and one write
// carries a supplied value and the decision that supplied it. mergeAnswers keeps the decisions it does not touch.
//
// DECIDED: no answer approves a section or changes its status. "Supply the value" stores the value as the
// document's answer for that input key (the answers route's rules and limits) and asks for a redraft of the
// sections it fills; "Retry" asks for a redraft of the section; "Mark not applicable" and "I'll write it myself"
// are recorded with who and when, put on the document's audit trail and noted on the section, which stays
// NEEDS_AUTHOR. The web has no not-applicable status a person may give (the units action route takes FILL,
// OVERRIDE, ACCEPT and FLAG only), so confirming one stays with the reviewer.

export const MAX_ANSWERS = 100;

const refuse = (status: number, code: string, message: string, details?: unknown) => new HttpError(status, code, message, details);

// The skill's sections as the decisions read them, in outline order.
export function decisionSections(skill: SkillRecord): { sections: DecisionSection[]; knownInputs: Set<string>; outline: string[] } {
  const needs = authorNeeds(skill);
  const keyOf = (id: string, use: "fills" | "picksColumnOf") => needs.inputs.find((need) => need[use].includes(id))?.key;
  const sections = skillOutline(skill).map(({ id, parsed }): DecisionSection => {
    const condition = needs.conditions.find((item) => item.section === id);
    const inputKey = keyOf(id, "fills");
    const columnInput = keyOf(id, "picksColumnOf");
    return {
      id,
      heading: parsed.heading || id,
      ...(inputKey ? { inputKey } : {}),
      ...(columnInput ? { columnInput } : {}),
      ...(condition ? { condition: { field: condition.field, ...(condition.inputKey ? { inputKey: condition.inputKey } : {}) } } : {}),
      sources: [...parsed.sources],
    };
  });
  return { sections, knownInputs: new Set(needs.inputs.map((need) => need.key)), outline: sections.map((section) => section.id) };
}

function documentSourceIds(documentId: string, saved: DocumentRecord | undefined): string[] {
  return store.docs.get(documentId)?.sourceIds ?? saved?.source_ids ?? [];
}

function viewOf(documentId: string, skill: SkillRecord, saved: DocumentRecord | undefined, units: Unit[]): DecisionsView {
  const { sections, knownInputs } = decisionSections(skill);
  return decisionsView({
    documentId,
    sections,
    units,
    records: saved?.inputs?.decisions ?? {},
    documentSources: documentSourceIds(documentId, saved),
    knownInputs,
  });
}

export async function documentDecisions(deps: Deps, documentId: string, skill: SkillRecord): Promise<DecisionsView> {
  const saved = (await deps.documents.currentOf(documentId))?.document;
  return viewOf(documentId, skill, saved, unitsForDoc(documentId));
}

// --- the answers ------------------------------------------------------------------------------------------------

export interface DecisionAnswer {
  number?: number;
  sectionId?: string;
  option: DecisionOptionId;
  value?: string;
}

export type UnappliedReason =
  | "unknown_number"
  | "unknown_section"
  | "number_section_mismatch"
  | "option_not_offered"
  | "value_missing"
  | "value_too_long"
  | "answered_twice"
  | "already_answered"
  // DF-73: the decision's section is locked, or was not given to the invited author answering.
  | "section_locked"
  | "section_not_assigned";

// Why the person answering may not change a section, or null when they may (sessionAuth.ts sectionEditRefusals).
export type SectionEditRefusal = (sectionId: string) => { reason: "section_locked" | "section_not_assigned"; message: string } | null;

export interface Unapplied {
  number?: number;
  sectionId?: string;
  reason: UnappliedReason;
  message: string;
}

export interface Applied {
  number: number;
  sectionId: string;
  heading: string;
  option: DecisionOptionId;
  label: string;
  value?: string;
}

export interface AppliedDecisions {
  applied: Applied[];
  unread: Unapplied[];
  // Section ids to redraft, in outline order: the generate route's sectionIds, with regenerate: true.
  regenerate: string[];
  view: DecisionsView;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const OPTIONS = new Set<string>(DECISION_OPTIONS);

// The body held to its shape: {answers: [{number | sectionId, option, value?}]}, at most MAX_ANSWERS. A body of
// the wrong shape is refused whole; refusals name counts and fields, never a value.
export function checkedAnswers(body: unknown): DecisionAnswer[] {
  if (!isRecord(body) || !Array.isArray(body.answers)) throw refuse(400, "invalid_body", "Send {answers: [{number or sectionId, option, value?}]}.");
  if (body.answers.length > MAX_ANSWERS) {
    throw refuse(422, "too_many_answers", `Send at most ${MAX_ANSWERS} answers at once.`, { count: body.answers.length, max: MAX_ANSWERS });
  }
  return body.answers.map((raw, index) => {
    if (!isRecord(raw)) throw refuse(400, "invalid_answer", "Each answer must be an object.", { index });
    const { number, sectionId, option, value } = raw;
    const hasNumber = number !== undefined;
    const hasSection = sectionId !== undefined;
    if (!hasNumber && !hasSection) throw refuse(400, "invalid_answer", "Each answer needs a number or a sectionId.", { index });
    if (hasNumber && !(typeof number === "number" && Number.isInteger(number) && number > 0)) {
      throw refuse(400, "invalid_answer", "number must be a positive whole number.", { index });
    }
    if (hasSection && !(typeof sectionId === "string" && sectionId.length > 0 && sectionId.length <= LIMITS.id)) {
      throw refuse(400, "invalid_answer", "sectionId must be a section id.", { index });
    }
    if (typeof option !== "string" || !OPTIONS.has(option)) {
      throw refuse(400, "invalid_answer", `option must be one of: ${DECISION_OPTIONS.join(", ")}.`, { index });
    }
    if (value !== undefined && typeof value !== "string") throw refuse(422, "invalid_answer", "A value must be text.", { index });
    return {
      ...(hasNumber ? { number: number as number } : {}),
      ...(hasSection ? { sectionId: sectionId as string } : {}),
      option: option as DecisionOptionId,
      ...(value !== undefined ? { value: value as string } : {}),
    };
  });
}

type Resolved = { answer: DecisionAnswer; decision: Decision };

// The decision an answer names, by number, section or both, or why it names none.
function target(answer: DecisionAnswer, view: DecisionsView): Decision | Omit<Unapplied, "number" | "sectionId"> {
  const byNumber = answer.number !== undefined ? view.decisions.find((item) => item.number === answer.number) : undefined;
  const bySection = answer.sectionId !== undefined ? view.decisions.find((item) => item.sectionId === answer.sectionId) : undefined;
  if (answer.number !== undefined && !byNumber) return { reason: "unknown_number", message: `There is no decision ${answer.number}.` };
  if (answer.sectionId !== undefined && !bySection) return { reason: "unknown_section", message: "No decision is open for that section." };
  if (byNumber && bySection && byNumber !== bySection) {
    return { reason: "number_section_mismatch", message: `Decision ${answer.number} is now another section; read the decisions again.` };
  }
  return (byNumber ?? bySection) as Decision;
}

// Each answer matched to one decision of the view, or set aside with the reason. A decision named more than once
// in one reply is answered neither time, whether or not each answer could be read (decisionReply.ts rule 2). A
// decision whose answer still holds is not answered again: it opens again when a redraft leaves the same question
// (lib/decisions.ts answerHolds), so a second answer, from a page read before the first, overwrites nothing.
function resolve(answers: DecisionAnswer[], view: DecisionsView, editRefusal: SectionEditRefusal): { resolved: Resolved[]; unread: Unapplied[] } {
  const unread: Unapplied[] = [];
  const resolved: Resolved[] = [];
  const where = (answer: DecisionAnswer) => ({
    ...(answer.number !== undefined ? { number: answer.number } : {}),
    ...(answer.sectionId !== undefined ? { sectionId: answer.sectionId } : {}),
  });
  const targets = answers.map((answer) => target(answer, view));
  const named = new Map<string, number>();
  for (const found of targets) if ("key" in found) named.set(found.key, (named.get(found.key) ?? 0) + 1);
  answers.forEach((answer, index) => {
    const found = targets[index];
    if (!("key" in found)) return void unread.push({ ...where(answer), ...found });
    const decision = found;
    const decided = { number: decision.number, sectionId: decision.sectionId };
    const refused = editRefusal(decision.sectionId);
    if (refused) return void unread.push({ ...decided, ...refused });
    if ((named.get(decision.key) ?? 0) > 1) {
      return void unread.push({ ...decided, reason: "answered_twice", message: `Decision ${decision.number} was answered more than once.` });
    }
    if (!decision.open) {
      return void unread.push({
        ...decided,
        reason: "already_answered",
        message: `Decision ${decision.number} is already answered; it opens again if a redraft leaves the same question.`,
      });
    }
    const applied = applicable(answer, decision);
    if ("reason" in applied) unread.push({ ...where(answer), ...applied });
    else resolved.push({ answer: applied, decision });
  });
  return { resolved, unread };
}

// An answer to an open decision as it is applied (a value kept only for an option that takes one), or why it
// cannot be: an option the decision does not offer, or a value missing or too long.
function applicable(answer: DecisionAnswer, decision: Decision): DecisionAnswer | Omit<Unapplied, "number" | "sectionId"> {
  const option = decision.options.find((item) => item.id === answer.option);
  if (!option) return { reason: "option_not_offered", message: `"${OPTION_LABELS[answer.option]}" is not an option for decision ${decision.number}.` };
  if (!option.needsValue) return { ...answer, value: undefined };
  if (answer.value === undefined || !answer.value.trim()) return { reason: "value_missing", message: `Decision ${decision.number} needs a value.` };
  if (answer.value.length > LIMITS.input) {
    return { reason: "value_too_long", message: `The value for decision ${decision.number} is longer than ${LIMITS.input} characters.` };
  }
  return answer;
}

// The section's note, with the decision noted after what the agents said (an earlier decision's line replaced).
const DECISION_LINE = " Decision: ";
function notedUnit(unit: Unit, line: string): Unit {
  const base = (unit.note ?? "").split(DECISION_LINE)[0];
  return { ...unit, note: `${base}${DECISION_LINE}${line}`.trim() };
}

const NOTE_LINES: Partial<Record<DecisionOptionId, (who: string, at: string) => string>> = {
  not_applicable: (who, at) => `marked not applicable by ${who} on ${at.slice(0, 10)}; it stays with the author until a reviewer acts on it.`,
  write_myself: (who, at) => `${who} will write this section (${at.slice(0, 10)}).`,
};

// Apply the author's answers: one new row for the document (written only if the row read is still current),
// carrying the supplied values, the decision records and an audit line per decision; then the section notes.
// A decision for a section the person may not change (editRefusal) is set aside with its reason.
export async function applyDecisions(
  deps: Deps,
  documentId: string,
  skill: SkillRecord,
  body: unknown,
  user: { email: string; name: string },
  editRefusal: SectionEditRefusal = () => null,
): Promise<AppliedDecisions> {
  const answers = checkedAnswers(body);
  const needs = authorNeeds(skill);
  const { outline } = decisionSections(skill);
  return withDocumentLock(documentId, async () => {
    const current = await deps.documents.currentOf(documentId);
    if (!current) throw refuse(404, "not_found", "Document not found.");
    const units = unitsForDoc(documentId);
    const view = viewOf(documentId, skill, current.document, units);
    const { resolved, unread } = resolve(answers, view, editRefusal);

    const now = deps.now();
    const at = now.toISOString();
    const before: StoredAnswers | null = current.document.inputs ?? null;
    const values = Object.fromEntries(
      resolved.flatMap(({ answer, decision }) =>
        answer.option === "supply_value" && decision.inputKey && answer.value !== undefined ? [[decision.inputKey, answer.value]] : [],
      ),
    );
    // Two decisions that supply different values for one input key are not applied: which one holds is the author's.
    const clashing = new Set(
      resolved
        .filter(({ answer, decision }) => answer.option === "supply_value" && decision.inputKey && values[decision.inputKey] !== answer.value)
        .map(({ decision }) => decision.inputKey as string),
    );
    const applying = resolved.filter(({ answer, decision }) => {
      if (answer.option !== "supply_value" || !clashing.has(decision.inputKey as string)) return true;
      unread.push({ number: decision.number, sectionId: decision.sectionId, reason: "answered_twice", message: `Decision ${decision.number} gives a different value for the same answer as another decision.` });
      return false;
    });
    for (const key of clashing) delete values[key];

    const unitOf = new Map(units.map((unit) => [unit.sectionId, unit]));
    const records: Record<string, DecisionRecord> = { ...(before?.decisions ?? {}) };
    const audit: DocumentAudit[] = [];
    const who = user.name.trim() || user.email;
    for (const { answer, decision } of applying) {
      records[decision.key] = {
        sectionId: decision.sectionId,
        reason: decision.reason,
        option: answer.option,
        ...(answer.value !== undefined ? { value: answer.value } : {}),
        answeredBy: user.email,
        answeredAt: at,
      };
      const answeredAgainst = unitOf.get(decision.sectionId)?.updatedAt;
      if (answeredAgainst) records[decision.key].unitUpdatedAt = answeredAgainst;
      audit.push({ at: "Decided", at_iso: at, who, action: `Decided "${OPTION_LABELS[answer.option]}" for "${decision.heading}"` });
    }

    let after: StoredAnswers | null = before;
    if (applying.length) {
      // Who answered the questions last changes only when a value is supplied.
      const supplied = Object.keys(values).length > 0;
      const merged = mergeAnswers(
        before,
        { answers: values },
        supplied ? user.email : (before?.answeredBy ?? ""),
        supplied ? at : (before?.answeredAt ?? ""),
      );
      after = { ...merged, decisions: records };
      // The stored set of inputs, as the request will carry it, held to the contract.
      checkedInputs(inputsFor(needs, after));
      await deps.documents.record({ ...current.document, inputs: after, audit: [...current.document.audit, ...audit] }, now, current.writtenAt);
    }

    // The noted sections are saved with the note (same version: a note is not a new draft), so it outlives a restart.
    const noted: Unit[] = [];
    for (const { answer, decision } of applying) {
      const line = NOTE_LINES[answer.option];
      const unit = unitOf.get(decision.sectionId);
      if (line && unit && store.units.get(unit.id) === unit) {
        const next = notedUnit(unit, line(who, at));
        upsertUnit(next);
        noted.push(next);
      }
    }
    await saveUnits(deps.units, noted);

    const changed = changedInputKeys(before, after);
    const retried = new Set(applying.filter(({ answer }) => answer.option === "retry").map(({ decision }) => decision.sectionId));
    const fromValues = new Set(affectedSections(needs, outline, changed));
    // A value supplied for a section's own question redrafts it, even when the stored answer was already that value.
    for (const { answer, decision } of applying) if (answer.option === "supply_value") fromValues.add(decision.sectionId);
    const wanted = new Set([...retried, ...fromValues]);
    const regenerate = [...outline.filter((id) => wanted.has(id)), ...[...wanted].filter((id) => !outline.includes(id))];

    const applied: Applied[] = applying.map(({ answer, decision }) => ({
      number: decision.number,
      sectionId: decision.sectionId,
      heading: decision.heading,
      option: answer.option,
      label: OPTION_LABELS[answer.option],
      ...(answer.value !== undefined ? { value: answer.value } : {}),
    }));
    const counts = Object.fromEntries(DECISION_OPTIONS.map((id) => [id, applied.filter((item) => item.option === id).length]).filter(([, n]) => n));
    console.log(
      JSON.stringify({
        at: "documents.decisions.apply",
        documentId,
        applied: applied.length,
        unread: unread.length,
        options: counts,
        changed: changed.length,
        regenerate: regenerate.length,
      }),
    );
    const finalView = viewOf(documentId, skill, { ...current.document, inputs: after }, unitsForDoc(documentId));
    return { applied, unread, regenerate, view: finalView };
  });
}
