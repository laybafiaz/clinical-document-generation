import { describe, expect, it } from "vitest";
import {
  AGENTS_NOT_APPLICABLE_NOTE,
  DEFAULT_OPTION,
  answerHolds,
  classify,
  decisionKey,
  decisionsView,
  leadingPlaceholder,
  optionsFor,
  pendingAfterRedraft,
  type DecisionSection,
} from "@/lib/decisions";
import { readDecisionRecords, type DecisionRecord } from "@/lib/decisionRecords";
import { mergeAnswers, readStoredAnswers } from "@/lib/questions";
import { NOT_APPLICABLE_NOTE, unitFromAgent } from "@/server/documents/agentGeneration";
import type { Unit } from "@/lib/types";

// Synthetic data only: the invented product XY-1234. Every unit below is built as the web builds one from an
// agent's unit (unitFromAgent), with the agents' own placeholder and note phrases (services/docgen-agents/shared).

const DOC = "doc-xy-1234";

function agentUnit(sectionId: string, heading: string, contentMd: string, note?: string, extra: Record<string, unknown> = {}): Unit {
  return unitFromAgent({ sectionId, heading, contentMd, status: "NEEDS_AUTHOR", ...(note ? { note } : {}), ...extra }, "1.0", DOC);
}

// One unit per phrase the agents write for a NEEDS_AUTHOR section.
const PHRASES = {
  // units.insert_input
  missingInput: agentUnit(
    "strength",
    "3. Strength",
    "[placeholder: awaiting 3. Strength from the person creating this document]",
    "Input 'strength' was not provided. It is entered by a person and never looked up.",
  ),
  // subagents.TableReader, column_input not given
  columnMissing: agentUnit(
    "composition",
    "4. Composition",
    "[placeholder: awaiting strength, which picks the column of Table 1 Composition of XY-1234 tablets]",
    "Input 'strength' was not provided, so no column was read.",
  ),
  // units.fill, no evidence
  noSourceCovers: agentUnit(
    "background",
    "6. Background",
    "[placeholder: no source in this document's packet covers 6. Background]",
    "Nothing was retrieved for this section, so no claim was written. The expectation on record is: The XY-1234 background.",
  ),
  // section_drafter.SectionDrafter, no sources assigned
  noSourceAssigned: agentUnit(
    "background",
    "6. Background",
    "[placeholder: no source is assigned to this section]",
    "The drafter only writes from the section's sources within the document's, and there are none.",
  ),
  // extraction.extract, no table with the label
  noSourceTable: agentUnit(
    "composition",
    "4. Composition",
    "[placeholder: no source in this document's packet has Table 1 Composition of XY-1234 tablets]",
    "Nothing in the document's sources carries a table labelled 'Table 1 Composition of XY-1234 tablets'.",
  ),
  // units.fill, every excerpt empty
  emptyExcerpts: agentUnit(
    "background",
    "6. Background",
    "[placeholder: retrieved sources for 6. Background carry no usable text]",
    "Evidence was returned but every excerpt was empty.",
  ),
  // drafting.compose, the drafter wrote nothing; the excerpts follow the placeholder
  draftedNothing: agentUnit(
    "background",
    "6. Background",
    "[placeholder: the drafting model found nothing for 6. Background in these excerpts]\n\nXY-1234 is an invented compound. (Synthetic Brochure p.2)",
    "The drafting model wrote nothing from the excerpts.",
    { citations: [{ sourceId: "demo-brochure", locator: "Synthetic Brochure p.2" }] },
  ),
  // composer._condition, governing field unsettled
  conditionUnsettled: agentUnit(
    "strength-bridging",
    "5. Strength bridging",
    "[placeholder: waiting on strength]",
    "This section applies only when strength is '10 mg', and strength has no settled value yet.",
  ),
  // extraction.extract, a blank cell
  tableBlank: agentUnit(
    "composition",
    "4. Composition",
    "[placeholder: Table 1 Composition of XY-1234 tablets in the sources has no 10 mg reading for 4. Composition]",
    "XY-1234 SmPC Table 1 Composition of XY-1234 tablets has no Lactose",
  ),
  // the web's own NOT_APPLICABLE mapping
  foundNotApplicable: unitFromAgent(
    { sectionId: "strength-bridging", heading: "5. Strength bridging", contentMd: "", status: "NOT_APPLICABLE", note: "Not applicable: applies only when strength is '10 mg'; it is '5 mg'." },
    "1.0",
    DOC,
  ),
  // a model-written placeholder mid-prose
  other: agentUnit("background", "6. Background", "XY-1234 is invented. [placeholder: the dose in children] (p.3)", ""),
};

describe("classify", () => {
  it("reads each of the agents' reasons from their exact phrases", () => {
    expect(classify(PHRASES.missingInput)).toMatchObject({ reason: "missing_input", inputKey: "strength" });
    expect(classify(PHRASES.columnMissing)).toMatchObject({ reason: "column_missing", inputKey: "strength" });
    expect(classify(PHRASES.noSourceCovers).reason).toBe("no_source");
    expect(classify(PHRASES.noSourceAssigned).reason).toBe("no_source");
    expect(classify(PHRASES.noSourceTable).reason).toBe("no_source");
    expect(classify(PHRASES.emptyExcerpts).reason).toBe("search_unanswered");
    expect(classify(PHRASES.draftedNothing).reason).toBe("search_unanswered");
    expect(classify(PHRASES.conditionUnsettled)).toMatchObject({ reason: "condition_unsettled", field: "strength" });
    expect(classify(PHRASES.tableBlank).reason).toBe("table_blank");
    expect(classify(PHRASES.foundNotApplicable).reason).toBe("found_not_applicable");
    expect(classify(PHRASES.other).reason).toBe("other");
  });

  it("reads the placeholder alone when the note is missing, and the note alone when the placeholder is", () => {
    expect(classify({ contentMd: PHRASES.missingInput.contentMd })).toEqual({ reason: "missing_input", placeholder: "awaiting 3. Strength from the person creating this document" });
    expect(classify({ contentMd: "", note: "Input 'applicant_name' was not provided. It is entered by a person and never looked up." })).toMatchObject({
      reason: "missing_input",
      inputKey: "applicant_name",
    });
    expect(classify({ contentMd: PHRASES.columnMissing.contentMd })).toMatchObject({ reason: "column_missing", inputKey: "strength" });
    expect(classify({ contentMd: "", note: "This section applies only when x is 'y', and x has no settled value yet." }).reason).toBe("condition_unsettled");
  });

  it("does not match a phrase that is merely similar, or a placeholder too long to be the agents'", () => {
    expect(classify({ contentMd: "[placeholder: no source covers this]" }).reason).toBe("other");
    expect(classify({ contentMd: "[placeholder: awaiting the sponsor's reply]" }).reason).toBe("other");
    expect(classify({ contentMd: `[placeholder: no source in this document's packet covers ${"x".repeat(3_000)}]` }).reason).toBe("other");
    expect(classify({ contentMd: "Some prose, then [placeholder: waiting on strength]" }).reason).toBe("other");
  });

  it("finds the leading placeholder only as the first paragraph", () => {
    expect(leadingPlaceholder("[placeholder: a]\n\nb")).toBe("a");
    expect(leadingPlaceholder("text [placeholder: a]")).toBeNull();
    expect(leadingPlaceholder("")).toBeNull();
  });

  it("holds the web's not-applicable note equal to the server's", () => {
    expect(AGENTS_NOT_APPLICABLE_NOTE).toBe(NOT_APPLICABLE_NOTE);
  });
});

describe("optionsFor", () => {
  const ids = (reason: Parameters<typeof optionsFor>[0], key?: string) => optionsFor(reason, key).map((option) => option.id);
  it("offers the options that fit the reason, and always not-applicable and write-it-myself", () => {
    expect(ids("missing_input", "strength")).toEqual(["supply_value", "not_applicable", "write_myself"]);
    expect(ids("column_missing", "strength")).toEqual(["supply_value", "not_applicable", "write_myself"]);
    expect(ids("no_source")).toEqual(["add_source", "retry", "not_applicable", "write_myself"]);
    expect(ids("search_unanswered")).toEqual(["add_source", "retry", "not_applicable", "write_myself"]);
    expect(ids("table_blank")).toEqual(["add_source", "retry", "not_applicable", "write_myself"]);
    expect(ids("condition_unsettled", "strength")).toEqual(["supply_value", "not_applicable", "write_myself"]);
    expect(ids("condition_unsettled")).toEqual(["retry", "not_applicable", "write_myself"]);
    expect(ids("found_not_applicable")).toEqual(["not_applicable", "write_myself"]);
    expect(ids("other")).toEqual(["retry", "not_applicable", "write_myself"]);
  });

  it("offers no value to supply without an input key the skill asks for", () => {
    expect(ids("missing_input")).toEqual(["not_applicable", "write_myself"]);
    expect(optionsFor("missing_input", "strength")[0]).toMatchObject({ label: "Supply the value", inputKey: "strength", needsValue: true });
    expect(optionsFor("no_source", undefined)[0]).toMatchObject({ label: "Add a source", href: "/library" });
  });
});

describe("decisionsView", () => {
  const SECTIONS: DecisionSection[] = [
    { id: "applicant", heading: "1. Applicant", inputKey: "applicant_name", sources: [] },
    { id: "strength", heading: "3. Strength", inputKey: "strength", sources: [] },
    { id: "composition", heading: "4. Composition", columnInput: "strength", sources: ["SmPC"] },
    { id: "strength-bridging", heading: "5. Strength bridging", condition: { field: "strength", inputKey: "strength" }, sources: [] },
    { id: "background", heading: "6. Background", sources: ["Brochure"] },
  ];
  const filled = { ...PHRASES.missingInput, sectionId: "applicant", id: `${DOC}:applicant`, status: "FILLED_CITED" as const };
  const view = (units: Unit[], records: Record<string, DecisionRecord> = {}) =>
    decisionsView({ documentId: DOC, sections: SECTIONS, units, records, documentSources: ["demo-brochure"], knownInputs: new Set(["applicant_name", "strength"]) });

  it("numbers the NEEDS_AUTHOR units 1..n in outline order, with reason, evidence, options and a default", () => {
    const result = view([PHRASES.draftedNothing, filled, PHRASES.conditionUnsettled, PHRASES.missingInput, { ...PHRASES.other, sectionId: "zz-gone", id: `${DOC}:zz-gone` }]);
    expect(result.decisions.map((item) => [item.number, item.sectionId, item.reason])).toEqual([
      [1, "strength", "missing_input"],
      [2, "strength-bridging", "condition_unsettled"],
      [3, "background", "search_unanswered"],
      [4, "zz-gone", "other"],
    ]);
    expect(result).toMatchObject({ total: 4, open: 4 });
    const [input, condition, search] = result.decisions;
    expect(input).toMatchObject({ key: "missing_input:strength", heading: "3. Strength", inputKey: "strength", default: DEFAULT_OPTION, answer: null, open: true });
    expect(condition.inputKey).toBe("strength");
    expect(condition.options[0].id).toBe("supply_value");
    expect(search.evidence).toEqual({
      citations: [{ sourceId: "demo-brochure", locator: "Synthetic Brochure p.2" }],
      excerpts: ["XY-1234 is an invented compound. (Synthetic Brochure p.2)"],
      sectionSources: ["Brochure"],
      documentSources: ["demo-brochure"],
    });
    expect(search.detail).toBe("the drafting model found nothing for 6. Background in these excerpts");
  });

  it("never picks an option: the default is shown and every decision is open until the author answers", () => {
    for (const unit of Object.values(PHRASES)) {
      const [decision] = view([unit]).decisions;
      expect(decision.default).toBe("write_myself");
      expect(decision.options.map((option) => option.id)).toContain(decision.default);
      expect(decision.open).toBe(true);
      expect(decision.answer).toBeNull();
    }
  });

  it("does not offer a value for an input key the skill does not ask for", () => {
    const unknown = agentUnit("strength", "3. Strength", PHRASES.missingInput.contentMd, "Input 'not_asked' was not provided. It is entered by a person and never looked up.");
    const [decision] = decisionsView({ documentId: DOC, sections: [], units: [unknown], records: {}, documentSources: [], knownInputs: new Set() }).decisions;
    expect(decision.inputKey).toBeUndefined();
    expect(decision.options.map((option) => option.id)).toEqual(["not_applicable", "write_myself"]);
  });

  it("does not fall back to the section's own key when the agents name a key the skill does not ask for", () => {
    const note = "Input 'not_asked' was not provided. It is entered by a person and never looked up.";
    const [input] = view([agentUnit("strength", "3. Strength", PHRASES.missingInput.contentMd, note)]).decisions;
    expect(input.inputKey).toBeUndefined();
    expect(input.options.map((option) => option.id)).not.toContain("supply_value");
    const columnNote = "Input 'not_asked' was not provided, so no column was read.";
    const [column] = view([agentUnit("composition", "4. Composition", PHRASES.columnMissing.contentMd, columnNote)]).decisions;
    expect(column.inputKey).toBeUndefined();
    // The placeholder alone names no key, so the section's declared key is still offered.
    const [placeholderOnly] = view([agentUnit("strength", "3. Strength", PHRASES.missingInput.contentMd, "")]).decisions;
    expect(placeholderOnly.inputKey).toBe("strength");
  });

  it("keeps an answer for the unit it was given against; a redraft reopens it unless it was a person's judgement", () => {
    const unit = PHRASES.noSourceCovers;
    const record = (option: DecisionRecord["option"], unitUpdatedAt = unit.updatedAt): DecisionRecord => ({
      sectionId: "background",
      reason: "no_source",
      option,
      answeredBy: "sarah.chen@example.com",
      answeredAt: "2026-10-06T14:00:00.000Z",
      unitUpdatedAt,
    });
    const key = decisionKey("background", "no_source");
    expect(view([unit], { [key]: record("retry") }).decisions[0]).toMatchObject({ open: false, previous: null });
    expect(view([unit], { [key]: record("retry", "2026-10-01T00:00:00.000Z") }).decisions[0]).toMatchObject({ open: true, answer: null, previous: { option: "retry" } });
    expect(view([unit], { [key]: record("not_applicable", "2026-10-01T00:00:00.000Z") }).decisions[0]).toMatchObject({ open: false, answer: { option: "not_applicable" } });
    expect(answerHolds(record("write_myself", "old"), unit)).toBe(true);
    // An answer to another reason for the same section is another question.
    expect(view([unit], { [decisionKey("background", "other")]: { ...record("not_applicable"), reason: "other" } }).decisions[0].open).toBe(true);
  });
});

describe("decision records on the stored answers", () => {
  const record: DecisionRecord = {
    sectionId: "background",
    reason: "no_source",
    option: "not_applicable",
    answeredBy: "sarah.chen@example.com",
    answeredAt: "2026-10-06T14:00:00.000Z",
    unitUpdatedAt: "2026-10-06T13:00:00.000Z",
  };

  it("reads well-formed records and drops the rest, never repairing one", () => {
    const raw = {
      "no_source:background": record,
      "no_source:other-key": record, // key does not match the record
      "bad:x": { ...record, reason: "bad" },
      "missing_input:strength": { ...record, sectionId: "strength", reason: "missing_input", option: "approve" },
      "retry:y": "not an object",
    };
    expect(readDecisionRecords(raw)).toEqual({ "no_source:background": record });
    expect(readDecisionRecords(null)).toEqual({});
    expect(readDecisionRecords([record])).toEqual({});
  });

  it("is kept when the questions' answers are saved, and absent when there are none", () => {
    const stored = readStoredAnswers({ answers: { strength: "5 mg" }, structuring: {}, skipped: [], answeredBy: "a", answeredAt: "b", decisions: { "no_source:background": record } });
    expect(stored?.decisions).toEqual({ "no_source:background": record });
    const merged = mergeAnswers(stored, { answers: { strength: "10 mg" } }, "c", "d");
    expect(merged.decisions).toEqual({ "no_source:background": record });
    expect(merged.answers).toEqual({ strength: "10 mg" });
    expect(readStoredAnswers({ answers: {}, structuring: {}, skipped: [], answeredBy: "", answeredAt: "" })).not.toHaveProperty("decisions");
    expect(mergeAnswers(null, { answers: { strength: "1" } }, "c", "d")).not.toHaveProperty("decisions");
  });
});

describe("the sections waiting for a redraft", () => {
  it("are kept when the redraft fails, so the author can ask again, and cleared only for what was redrafted", () => {
    expect(pendingAfterRedraft(["strength", "background"], ["strength", "background"], false)).toEqual(["strength", "background"]);
    expect(pendingAfterRedraft(["strength", "background"], ["strength", "background"], true)).toEqual([]);
    // Applied while the redraft ran: still waiting after it succeeds.
    expect(pendingAfterRedraft(["strength", "background", "composition"], ["strength", "background"], true)).toEqual(["composition"]);
  });
});
