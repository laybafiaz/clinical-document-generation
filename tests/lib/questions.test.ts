import { describe, expect, it } from "vitest";
import {
  affectedSections,
  changedInputKeys,
  declaredQuestions,
  inputsFor,
  mergeAnswers,
  needsAsking,
  progressLine,
  questionText,
  questionsView,
  readStoredAnswers,
  reasonLines,
  structuringFor,
  withStructuringAnswers,
  type StoredAnswers,
} from "@/lib/questions";
import { sectionNeeds, type OutlineSection } from "@/lib/sectionKinds";
import { allItems, changeFrom, draftKey, draftsAfterSave, draftsFrom, skipChange } from "@/components/questions/answerDrafts";
import { headerGenerate } from "@/components/questions/generateGate";

// Synthetic data only: the invented product XY-1234.

const OUTLINE: OutlineSection[] = [
  { id: "applicant", heading: "1. Applicant", metadata: { kind: "input", input_key: "applicant_name" } },
  { id: "urgent", heading: "2. Urgent", metadata: { kind: "fixed", fixed_value: "No" } },
  { id: "strength", heading: "3. Strength", metadata: { kind: "input", input_key: "strength" } },
  { id: "composition", heading: "4. Composition", metadata: { kind: "extract", table: "Table 1 XY-1234", column_input: "strength" } },
  { id: "expedited-review", heading: "5. Expedited review", metadata: { applies_when: { field: "urgent", one_of: ["Yes"] } } },
  { id: "strength-bridging", heading: "6. Strength bridging", metadata: { applies_when: { field: "strength", one_of: ["10 mg"] } } },
  { id: "bridging-summary", heading: "7. Bridging summary", metadata: { applies_when: { field: "strength-bridging", one_of: ["Yes"] } } },
  { id: "background", heading: "8. Background" },
];
const QUESTIONS = ["Which XY-1234 strengths are filed?"];
const needs = sectionNeeds(OUTLINE, QUESTIONS);
const headings = new Map(OUTLINE.map((section) => [section.id, section.heading ?? section.id]));
const ids = OUTLINE.map((section) => section.id);

const stored = (over: Partial<StoredAnswers> = {}): StoredAnswers => ({
  answers: {},
  structuring: {},
  skipped: [],
  skippedStructuring: [],
  answeredBy: "sarah.chen@example.com",
  answeredAt: "2026-10-06T14:00:00.000Z",
  ...over,
});

describe("the questions view", () => {
  it("asks each input with its question, why and no answer, then the structuring questions, two at a time", () => {
    const view = questionsView("doc-1", needs, headings, null);
    expect(view.inputs.map((item) => [item.key, item.question])).toEqual([
      ["applicant_name", 'What should "1. Applicant" say?'],
      ["strength", 'What should "3. Strength" say?'],
    ]);
    expect(view.inputs[1].why).toEqual({
      fills: [{ id: "strength", heading: "3. Strength" }],
      picksColumnOf: [{ id: "composition", heading: "4. Composition" }],
      decides: [{ id: "strength-bridging", heading: "6. Strength bridging", oneOf: ["10 mg"] }],
    });
    expect(view.structuring).toEqual([{ kind: "structuring", key: QUESTIONS[0], question: QUESTIONS[0], answer: null, skipped: false }]);
    expect(view).toMatchObject({ total: 3, answered: 0, skipped: 0, complete: false, answeredBy: null, answeredAt: null });
    expect(view.next.map((item) => item.key)).toEqual(["applicant_name", "strength"]);
    expect(needsAsking(view)).toBe(true);
  });

  it("moves on past answered and skipped items, in outline order, and is complete only when all are answered", () => {
    const answered = questionsView("doc-1", needs, headings, stored({ answers: { applicant_name: "XY-1234 Ltd" } }));
    expect(answered.next.map((item) => item.key)).toEqual(["strength", QUESTIONS[0]]);
    expect(answered.inputs[0].answer).toBe("XY-1234 Ltd");

    const skipped = questionsView("doc-1", needs, headings, stored({ answers: { applicant_name: "XY-1234 Ltd" }, skipped: ["strength"], skippedStructuring: [QUESTIONS[0]] }));
    expect(skipped.next).toEqual([]);
    expect(skipped).toMatchObject({ answered: 1, skipped: 2, complete: false });
    expect(needsAsking(skipped)).toBe(false);

    const all = questionsView(
      "doc-1",
      needs,
      headings,
      stored({ answers: { applicant_name: "XY-1234 Ltd", strength: "10 mg" }, structuring: { [QUESTIONS[0]]: "5 mg and 10 mg" } }),
    );
    expect(all).toMatchObject({ answered: 3, complete: true, next: [], answeredBy: "sarah.chen@example.com" });
  });

  it("orders inputs by their first use in the outline, whatever order the needs list them in", () => {
    const view = questionsView("doc-1", { ...needs, inputs: [...needs.inputs].reverse() }, headings, null);
    expect(view.inputs.map((item) => item.key)).toEqual(["applicant_name", "strength"]);
  });

  it("asks for a column when the input only picks one, and keeps a heading that is already a question", () => {
    expect(questionText("4. Composition", true)).toBe('Which column should "4. Composition" use?');
    expect(questionText("Which strength?", false)).toBe("Which strength?");
  });

  it("is empty and asks nothing for a skill without inputs or questions", () => {
    const view = questionsView("doc-1", sectionNeeds([{ id: "background", heading: "Background" }]), headings, null);
    expect(view).toMatchObject({ total: 0, complete: true, next: [] });
    expect(needsAsking(view)).toBe(false);
  });
});

describe("the reason and progress lines", () => {
  it("says what an input fills, which column it picks and what it decides, with the values", () => {
    const [applicant, strength] = questionsView("doc-1", needs, headings, null).inputs;
    expect(reasonLines(applicant)).toEqual(["Fills: 1. Applicant"]);
    expect(reasonLines(strength)).toEqual([
      "Fills: 3. Strength",
      "Picks the column of: 4. Composition",
      "Decides whether: 6. Strength bridging applies (when 10 mg)",
    ]);
  });

  it("says a structuring question is not sent to the agents yet", () => {
    const [question] = questionsView("doc-1", needs, headings, null).structuring;
    expect(reasonLines(question)).toEqual(["Shapes the document's structure. Your answer is sent to the drafter with the document's instructions."]);
  });

  it("counts what is answered", () => {
    expect(progressLine({ answered: 3, total: 5 })).toBe("3 of 5 answered");
  });
});

describe("merging a change", () => {
  it("sets values exactly as typed, clears blank ones, and records who and when", () => {
    const merged = mergeAnswers(
      stored({ answers: { applicant_name: "Old" } }),
      { answers: { applicant_name: "  XY-1234 Ltd  ", strength: "   " } },
      "sam.nguyen@example.com",
      "2026-10-06T15:00:00.000Z",
    );
    expect(merged).toEqual({
      answers: { applicant_name: "  XY-1234 Ltd  " },
      structuring: {},
      skipped: [],
      skippedStructuring: [],
      answeredBy: "sam.nguyen@example.com",
      answeredAt: "2026-10-06T15:00:00.000Z",
    });
    expect(mergeAnswers(merged, { answers: { applicant_name: null } }, "x", "t").answers).toEqual({});
  });

  it("clears the answer of a skipped item, and un-skips an item when it is answered", () => {
    const skipped = mergeAnswers(stored({ answers: { strength: "10 mg" } }), { skipped: ["strength"] }, "x", "t");
    expect(skipped).toMatchObject({ answers: {}, skipped: ["strength"] });
    expect(mergeAnswers(skipped, { answers: { strength: "5 mg" } }, "x", "t")).toMatchObject({ answers: { strength: "5 mg" }, skipped: [] });
    expect(mergeAnswers(null, { answers: { strength: "5 mg" }, skipped: ["strength"] }, "x", "t")).toMatchObject({ answers: { strength: "5 mg" }, skipped: [] });
  });

  it("keeps structuring answers apart from the inputs", () => {
    const merged = mergeAnswers(null, { structuring: { [QUESTIONS[0]]: "5 mg" } }, "x", "t");
    expect(merged.structuring).toEqual({ [QUESTIONS[0]]: "5 mg" });
    expect(inputsFor(needs, merged)).toEqual({});
  });
});

describe("the inputs sent", () => {
  it("sends only answered keys the skill still needs, never a skipped, unanswered or stale key", () => {
    expect(inputsFor(needs, stored({ answers: { applicant_name: "XY-1234 Ltd", retired_key: "x" }, skipped: ["strength"] }))).toEqual({
      applicant_name: "XY-1234 Ltd",
    });
    expect(inputsFor(needs, null)).toEqual({});
  });
});

describe("the sections a change touches", () => {
  it("lists the fills, the column picks and the decided sections, and every section governed by those", () => {
    expect(affectedSections(needs, ids, ["strength"])).toEqual(["strength", "composition", "strength-bridging", "bridging-summary"]);
    expect(affectedSections(needs, ids, ["applicant_name"])).toEqual(["applicant"]);
    expect(affectedSections(needs, ids, [])).toEqual([]);
  });

  it("counts a key as changed when its value is set, changed, cleared or skipped, and not when it is the same", () => {
    const before = stored({ answers: { applicant_name: "A", strength: "5 mg" } });
    expect(changedInputKeys(before, stored({ answers: { applicant_name: "A", strength: "10 mg" } }))).toEqual(["strength"]);
    expect(changedInputKeys(before, stored({ answers: { applicant_name: "A" } }))).toEqual(["strength"]);
    expect(changedInputKeys(before, before)).toEqual([]);
    expect(changedInputKeys(null, before).sort()).toEqual(["applicant_name", "strength"]);
  });
});

describe("the stored answers read back", () => {
  it("keeps what it can read and drops what it cannot, never repairing it", () => {
    expect(readStoredAnswers(null)).toBeNull();
    expect(readStoredAnswers("text")).toBeNull();
    expect(
      readStoredAnswers({ answers: { a: "x", b: 3, c: "  " }, structuring: [], skipped: ["k", 1, "k"], skippedStructuring: "q", answeredBy: "s", answeredAt: 5 }),
    ).toEqual({ answers: { a: "x" }, structuring: {}, skipped: ["k"], skippedStructuring: [], answeredBy: "s", answeredAt: "" });
  });
});

describe("the panel's drafts", () => {
  it("prefills the boxes and saves only what was edited, under answers or structuring", () => {
    const view = questionsView("doc-1", needs, headings, stored({ answers: { applicant_name: "XY-1234 Ltd" } }));
    const items = [...view.inputs, ...view.structuring];
    const drafts = draftsFrom(items);
    expect(drafts[draftKey(view.inputs[0])]).toBe("XY-1234 Ltd");
    expect(changeFrom(items, drafts)).toEqual({ answers: {}, structuring: {} });
    const edited = { ...drafts, [draftKey(view.inputs[0])]: "", [draftKey(view.inputs[1])]: "10 mg", [draftKey(view.structuring[0])]: "5 mg" };
    expect(changeFrom(items, edited)).toEqual({ answers: { applicant_name: null, strength: "10 mg" }, structuring: { [QUESTIONS[0]]: "5 mg" } });
    expect(skipChange(view.inputs[1])).toEqual({ skipped: ["strength"] });
  });

  it("drops what was typed into an item the save skipped, and keeps it for one still unanswered", () => {
    const before = questionsView("doc-1", needs, headings, null);
    const typed = { ...draftsFrom(allItems(before)), [draftKey(before.inputs[0])]: "XY-1234 Ltd", [draftKey(before.inputs[1])]: "10 mg" };
    const saved = questionsView("doc-1", needs, headings, mergeAnswers(null, skipChange(before.inputs[1]), "x", "t"));
    const after = draftsAfterSave(typed, saved);
    expect(after[draftKey(saved.inputs[1])]).toBe("");
    expect(after[draftKey(saved.inputs[0])]).toBe("XY-1234 Ltd");
    // Saving from Edit later must not turn the skipped item into an answered one.
    expect(changeFrom(allItems(saved), after).answers).toEqual({ applicant_name: "XY-1234 Ltd" });
  });
});

describe("the header's Generate button", () => {
  it("is disabled while the questions are asked, and asks first when nothing has been generated", () => {
    expect(headerGenerate({ phase: "questions", busy: false, generated: false })).toBe("disabled");
    expect(headerGenerate({ phase: "questions", busy: false, generated: true })).toBe("disabled");
    expect(headerGenerate({ phase: "review", busy: true, generated: true })).toBe("disabled");
    expect(headerGenerate({ phase: "review", busy: false, generated: false })).toBe("askFirst");
    expect(headerGenerate({ phase: "review", busy: false, generated: true })).toBe("regenerate");
  });
});

describe("keys that are also an object's own names", () => {
  // A request body as the route reads it: JSON.parse gives "__proto__" as an own key, as the author sent it.
  const body = <T>(json: string): T => JSON.parse(json) as T;
  const protoNeeds = sectionNeeds([{ id: "proto", heading: "1. Proto", metadata: { kind: "input", input_key: "__proto__" } }]);
  const protoHeadings = new Map([["proto", "1. Proto"]]);

  it("stores, shows and sends an answer to an input keyed __proto__", () => {
    const merged = mergeAnswers(null, body('{"answers": {"__proto__": "XY-1234 Ltd"}}'), "x", "t");
    expect(Object.entries(merged.answers)).toEqual([["__proto__", "XY-1234 Ltd"]]);
    expect(Object.entries(inputsFor(protoNeeds, merged))).toEqual([["__proto__", "XY-1234 Ltd"]]);
    expect(questionsView("doc-1", protoNeeds, protoHeadings, merged).inputs[0]).toMatchObject({ key: "__proto__", answer: "XY-1234 Ltd" });
    expect(changedInputKeys(null, merged)).toEqual(["__proto__"]);
    const read = readStoredAnswers(JSON.parse(JSON.stringify(merged)));
    expect(Object.entries(read?.answers ?? {})).toEqual([["__proto__", "XY-1234 Ltd"]]);
  });

  it("saves the panel's box for an input keyed __proto__", () => {
    const items = questionsView("doc-1", protoNeeds, protoHeadings, null).inputs;
    const change = changeFrom(items, { [draftKey(items[0])]: "XY-1234 Ltd" });
    expect(Object.entries(change.answers ?? {})).toEqual([["__proto__", "XY-1234 Ltd"]]);
    expect(JSON.parse(JSON.stringify(change))).toEqual(body('{"answers": {"__proto__": "XY-1234 Ltd"}, "structuring": {}}'));
  });
});

describe("an input key and a structuring question with the same text", () => {
  // Both are accepted independently: the input key from the section's metadata, the question from the skill.
  const sameNeeds = sectionNeeds([{ id: "strength", heading: "1. Strength", metadata: { kind: "input", input_key: "strength" } }], ["strength"]);
  const sameHeadings = new Map([["strength", "1. Strength"]]);

  it("skips only the item skipped", () => {
    const both = mergeAnswers(null, { answers: { strength: "10 mg" }, structuring: { strength: "5 mg and 10 mg" } }, "x", "t");
    const view = questionsView("doc-1", sameNeeds, sameHeadings, both);
    const skippedInput = mergeAnswers(both, skipChange(view.inputs[0]), "x", "t");
    expect(skippedInput).toMatchObject({ answers: {}, structuring: { strength: "5 mg and 10 mg" } });
    const skippedQuestion = mergeAnswers(both, skipChange(view.structuring[0]), "x", "t");
    expect(skippedQuestion).toMatchObject({ answers: { strength: "10 mg" }, structuring: {} });
    const shown = questionsView("doc-1", sameNeeds, sameHeadings, skippedQuestion);
    expect([shown.inputs[0].skipped, shown.structuring[0].skipped]).toEqual([false, true]);
  });

  it("un-skips only the item answered", () => {
    const view = questionsView("doc-1", sameNeeds, sameHeadings, null);
    let merged = mergeAnswers(null, skipChange(view.inputs[0]), "x", "t");
    merged = mergeAnswers(merged, skipChange(view.structuring[0]), "x", "t");
    merged = mergeAnswers(merged, { structuring: { strength: "5 mg and 10 mg" } }, "x", "t");
    const shown = questionsView("doc-1", sameNeeds, sameHeadings, merged);
    expect([shown.inputs[0].skipped, shown.structuring[0].skipped]).toEqual([true, false]);
    expect(shown.next).toEqual([]);
  });
});

describe("declared questions and structuring answers", () => {
  it("asks an input in the words its section declares, falling back to its heading's form", () => {
    const declared = declaredQuestions([...OUTLINE.slice(0, 2), { id: "strength", metadata: { kind: "input", input_key: "strength", question: "  Which XY-1234 strength is filed?  " } }]);
    expect([...declared]).toEqual([["strength", "Which XY-1234 strength is filed?"]]);
    const view = questionsView("doc-1", needs, headings, null, declared);
    expect(view.inputs.map((item) => [item.key, item.question])).toEqual([
      ["applicant_name", 'What should "1. Applicant" say?'],
      ["strength", "Which XY-1234 strength is filed?"],
    ]);
  });

  it("sends only the answers to the questions the skill asks now, after the instructions, and leaves the instructions alone with none", () => {
    const answers = structuringFor(needs, stored({ structuring: { [QUESTIONS[0]]: "5 mg only", "A removed question?": "x", [`${QUESTIONS[0]} `]: " " } }));
    expect(answers).toEqual({ [QUESTIONS[0]]: "5 mg only" });
    expect(withStructuringAnswers("Write for XY-1234 reviewers.", answers)).toBe(
      `Write for XY-1234 reviewers.

The author's answers to the skill's questions:
- ${QUESTIONS[0]} Answer: 5 mg only`,
    );
    expect(withStructuringAnswers(undefined, answers)).toBe(`The author's answers to the skill's questions:
- ${QUESTIONS[0]} Answer: 5 mg only`);
    expect(withStructuringAnswers("  As typed.  ", {})).toBe("  As typed.  ");
    expect(withStructuringAnswers(undefined, { [QUESTIONS[0]]: "  " })).toBeUndefined();
  });
});
