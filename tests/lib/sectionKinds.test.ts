import { describe, expect, it } from "vitest";
import {
  DECLARATION_LIMITS,
  KIND_KEYS,
  SECTION_KINDS,
  readOutline,
  readSectionDeclaration,
  sectionNeeds,
  type OutlineSection,
} from "@/lib/sectionKinds";
import { ID_PATTERN, LIMITS, MAX_INPUTS, MAX_SOURCE_MAPPINGS, SECTION_KINDS as CONTRACT_KINDS, SectionPlan } from "@/server/agents/contract";

// A synthetic outline for the invented product XY-1234: the person's inputs, a fixed value, a table read, and
// conditions decided by each of the three deciders.
const OUTLINE: OutlineSection[] = [
  { id: "applicant", heading: "1. Applicant", metadata: { kind: "input", input_key: "applicant_name" } },
  { id: "urgent", heading: "2. Urgent", metadata: { kind: "fixed", fixed_value: "No" } },
  { id: "strength", heading: "3. Strength", metadata: { kind: "input", input_key: "strength" } },
  {
    id: "composition",
    heading: "4. Composition",
    metadata: { kind: "extract", table: "Table 1 Composition of XY-1234 tablets", column_input: "strength", exclude_rows: ["Total"] },
  },
  { id: "expedited", heading: "5. Expedited review", metadata: { applies_when: { field: "urgent", one_of: ["Yes"] } } },
  { id: "bridging", heading: "6. Strength bridging", metadata: { applies_when: { field: "strength", one_of: ["10 mg", "20 mg"] } } },
  { id: "stability", heading: "7. Stability", metadata: { source_mapping: [{ source: "stability report" }] } },
  { id: "commitments", heading: "8. Stability commitments", metadata: { applies_when: { field: "stability", one_of: ["Ongoing"] } } },
];

describe("readSectionDeclaration", () => {
  it("reports a source_mapping longer than the agents accept, rather than storing it", () => {
    const mapping = (n: number) => ({ source_mapping: Array.from({ length: n }, (_, i) => ({ source: `XY-1234 report ${i + 1}` })) });
    expect(readSectionDeclaration(mapping(MAX_SOURCE_MAPPINGS)).problems).toEqual([]);
    expect(readSectionDeclaration(mapping(MAX_SOURCE_MAPPINGS + 1)).problems).toEqual([
      `source_mapping must list at most ${MAX_SOURCE_MAPPINGS} sources`,
    ]);
  });

  it("reads no metadata, empty metadata or no kind as an evidence section, exactly as before", () => {
    for (const metadata of [undefined, null, {}, { section_key: "background", source_mapping: [{ source: "protocol" }] }, { kind: "" }]) {
      expect(readSectionDeclaration(metadata)).toEqual({ declaration: { kind: "evidence" }, problems: [] });
    }
  });

  it("reads each kind and its fields in the contract's spelling", () => {
    expect(readSectionDeclaration({ kind: "input", input_key: " applicant_name " }).declaration).toEqual({ kind: "input", inputKey: "applicant_name" });
    expect(readSectionDeclaration({ kind: "Fixed", fixed_value: "No" }).declaration).toEqual({ kind: "fixed", fixedValue: "No" });
    expect(readSectionDeclaration({ kind: "fixed", fixed_value: "" })).toEqual({ declaration: { kind: "fixed", fixedValue: "" }, problems: [] });
    expect(readSectionDeclaration({ kind: "extract", table: "Table 1", rows: ["Core", "Coating"], column: "5 mg" }).declaration).toEqual({
      kind: "extract",
      table: "Table 1",
      rows: ["Core", "Coating"],
      column: "5 mg",
    });
    expect(readSectionDeclaration({ kind: "extract", table: "Table 1", column_input: "strength", exclude_rows: [] }).declaration).toEqual({
      kind: "extract",
      table: "Table 1",
      columnInput: "strength",
      excludeRows: [],
    });
  });

  it("reads a condition on any kind", () => {
    expect(readSectionDeclaration({ applies_when: { field: "urgent", one_of: ["Yes"] } }).declaration).toEqual({
      kind: "evidence",
      appliesWhen: { field: "urgent", oneOf: ["Yes"] },
    });
    expect(readSectionDeclaration({ kind: "fixed", fixed_value: "N/A", applies_when: { field: "urgent", one_of: ["No"] } }).declaration.appliesWhen).toEqual({
      field: "urgent",
      oneOf: ["No"],
    });
  });

  it("names what a kind lacks", () => {
    expect(readSectionDeclaration({ kind: "input" }).problems).toEqual(['kind "input" needs input_key']);
    expect(readSectionDeclaration({ kind: "fixed" }).problems).toEqual(['kind "fixed" needs fixed_value']);
    expect(readSectionDeclaration({ kind: "extract", column: "5 mg" }).problems).toEqual(['kind "extract" needs table']);
    expect(readSectionDeclaration({ kind: "extract", table: "T" }).problems).toEqual(['kind "extract" needs exactly one of column or column_input']);
    expect(readSectionDeclaration({ kind: "extract", table: "T", column: "c", column_input: "k" }).problems).toContain(
      'kind "extract" needs exactly one of column or column_input',
    );
    expect(readSectionDeclaration({ kind: "extract", table: "T", column: "c", rows: ["a"], exclude_rows: ["b"] }).problems).toEqual([
      "an extract section takes rows or exclude_rows, not both",
    ]);
  });

  it("refuses a kind it does not know rather than guessing one", () => {
    const read = readSectionDeclaration({ kind: "narrative" });
    expect(read.problems).toEqual(["kind must be one of evidence, input, fixed, extract"]);
    expect(readSectionDeclaration({ kind: 3 }).problems).toHaveLength(1);
  });

  it("names a key that belongs to another kind, including on a section with no kind", () => {
    expect(readSectionDeclaration({ input_key: "applicant_name" }).problems).toEqual(['input_key is for a section of kind "input", and this one is "evidence"']);
    expect(readSectionDeclaration({ kind: "input", input_key: "a", fixed_value: "No" }).problems).toEqual([
      'fixed_value is for a section of kind "fixed", and this one is "input"',
    ]);
    expect(readSectionDeclaration({ kind: "fixed", fixed_value: "No", source_mapping: [{ source: "protocol" }] }).problems).toEqual([
      'source_mapping is for a section of kind "evidence", and this one is "fixed"',
    ]);
  });

  it("lets an evidence-only key that carries nothing through on any kind", () => {
    const quiet = { source_mapping: [{ source: " " }], human_review_trigger: "none - always generated" };
    expect(readSectionDeclaration({ kind: "input", input_key: "a", ...quiet }).problems).toEqual([]);
    expect(readSectionDeclaration({ kind: "input", input_key: "a", human_review_trigger: "the study is blinded" }).problems).toHaveLength(1);
  });

  it("holds each value to the contract's limits, and never names the value", () => {
    const long = "x".repeat(DECLARATION_LIMITS.input + 1);
    const cases: [Record<string, unknown>, string][] = [
      [{ kind: "input", input_key: "bad\nkey" }, "input_key must be an id"],
      [{ kind: "input", input_key: "k".repeat(257) }, "input_key must be an id"],
      [{ kind: "fixed", fixed_value: long }, "fixed_value must be text"],
      [{ kind: "fixed", fixed_value: 5 }, "fixed_value must be text"],
      [{ kind: "extract", table: " ", column: "c" }, "table must be text"],
      [{ kind: "extract", table: "T", column: "c", rows: [] }, "rows must list 1 to 200"],
      [{ kind: "extract", table: "T", column: "c", rows: Array(201).fill("r") }, "rows must list 1 to 200"],
      [{ kind: "extract", table: "T", column: "c", exclude_rows: [1] }, "exclude_rows must list"],
      [{ applies_when: "urgent" }, "applies_when must be an object"],
      [{ applies_when: { field: "urgent", one_of: [] } }, "applies_when.one_of must list"],
      [{ applies_when: { field: "urgent", oneOf: ["Yes"] } }, "applies_when takes only field and one_of"],
      [{ applies_when: { one_of: ["Yes"] } }, "applies_when.field must name a section id"],
    ];
    for (const [metadata, expected] of cases) {
      const { problems } = readSectionDeclaration(metadata);
      expect(problems.some((problem) => problem.startsWith(expected)), `${JSON.stringify(metadata)} -> ${problems}`).toBe(true);
      expect(problems.join(" ")).not.toContain(long);
    }
  });
});

describe("readOutline", () => {
  it("keeps a condition that names an earlier section", () => {
    const outline = readOutline(OUTLINE);
    expect(outline.every((entry) => entry.problems.length === 0)).toBe(true);
    expect(outline[4]).toMatchObject({ id: "expedited", declaration: { appliesWhen: { field: "urgent", oneOf: ["Yes"] } } });
  });

  it("names a condition on itself, a later section or one the skill does not have, and drops it", () => {
    const outline = readOutline([
      { id: "a", metadata: { applies_when: { field: "a", one_of: ["x"] } } },
      { id: "b", metadata: { applies_when: { field: "c", one_of: ["x"] } } },
      { id: "c", metadata: { applies_when: { field: "missing", one_of: ["x"] } } },
    ]);
    expect(outline.map((entry) => entry.problems)).toEqual([
      ["applies_when.field names this section itself"],
      ["applies_when.field names a section that comes after this one"],
      ["applies_when.field names a section the skill does not have"],
    ]);
    expect(outline.every((entry) => entry.declaration.appliesWhen === undefined)).toBe(true);
  });
});

describe("sectionNeeds", () => {
  it("lists each input with every use of it, each condition with who decides it, and the structuring questions", () => {
    const needs = sectionNeeds(OUTLINE, [" Which strengths does XY-1234 come in? ", ""]);
    expect(needs).toEqual({
      inputs: [
        { key: "applicant_name", label: "1. Applicant", fills: ["applicant"], picksColumnOf: [], decides: [] },
        { key: "strength", label: "3. Strength", fills: ["strength"], picksColumnOf: ["composition"], decides: ["bridging"] },
      ],
      conditions: [
        { section: "expedited", field: "urgent", oneOf: ["Yes"], decidedBy: "skill", applies: false },
        { section: "bridging", field: "strength", oneOf: ["10 mg", "20 mg"], decidedBy: "author", inputKey: "strength" },
        { section: "commitments", field: "stability", oneOf: ["Ongoing"], decidedBy: "generation" },
      ],
      structuringQuestions: ["Which strengths does XY-1234 come in?"],
      problems: [],
    });
  });

  it("says whether a skill-decided section applies, comparing the fixed value exactly", () => {
    const needs = sectionNeeds([
      { id: "urgent", metadata: { kind: "fixed", fixed_value: "No" } },
      { id: "routine", metadata: { applies_when: { field: "urgent", one_of: ["No"] } } },
      { id: "lower", metadata: { applies_when: { field: "urgent", one_of: ["no"] } } },
    ]);
    expect(needs.conditions.map((condition) => condition.applies)).toEqual([true, false]);
    expect(needs.inputs).toEqual([]);
  });

  it("decides by generation a condition on an extract section", () => {
    const needs = sectionNeeds([
      { id: "assay", metadata: { kind: "extract", table: "Table 2", column: "Result" } },
      { id: "retest", metadata: { applies_when: { field: "assay", one_of: ["Fail"] } } },
    ]);
    expect(needs.conditions).toEqual([{ section: "retest", field: "assay", oneOf: ["Fail"], decidedBy: "generation" }]);
  });

  it("labels an input with its key when the section has no heading, and merges every use of one key", () => {
    const needs = sectionNeeds([
      { id: "a", metadata: { kind: "input", input_key: "site" } },
      { id: "b", heading: "Site again", metadata: { kind: "input", input_key: "site" } },
    ]);
    expect(needs.inputs).toEqual([{ key: "site", label: "site", fills: ["a", "b"], picksColumnOf: [], decides: [] }]);
  });

  it("lists a wrongly declared section as a problem and counts only what it declares correctly", () => {
    const needs = sectionNeeds([
      { id: "applicant", metadata: { kind: "input" } },
      { id: "bridging", metadata: { applies_when: { field: "applicant", one_of: ["x"] } } },
      { id: "later", metadata: { applies_when: { field: "nowhere", one_of: ["x"] } } },
    ]);
    expect(needs.inputs).toEqual([]);
    expect(needs.conditions).toEqual([]);
    expect(needs.problems).toEqual([
      { section: "applicant", problem: 'kind "input" needs input_key' },
      { section: "later", problem: "applies_when.field names a section the skill does not have" },
    ]);
  });

  it("names a skill that uses more input keys than a request takes", () => {
    const many = Array.from({ length: MAX_INPUTS + 1 }, (_, i) => ({ id: `s${i}`, metadata: { kind: "input", input_key: `k${i}` } }));
    const needs = sectionNeeds(many);
    expect(needs.inputs).toHaveLength(MAX_INPUTS + 1);
    expect(needs.problems).toEqual([{ section: null, problem: `the skill uses ${MAX_INPUTS + 1} input keys; a request takes at most ${MAX_INPUTS}` }]);
  });

  it("needs nothing from a skill whose sections are all evidence", () => {
    expect(sectionNeeds([{ id: "background" }, { id: "dosing", metadata: {} }])).toEqual({ inputs: [], conditions: [], structuringQuestions: [], problems: [] });
  });
});

describe("the declaration keys follow the contract", () => {
  it("has the contract's kinds and limits", () => {
    expect([...SECTION_KINDS]).toEqual([...CONTRACT_KINDS]);
    expect(DECLARATION_LIMITS).toMatchObject({
      id: LIMITS.id,
      heading: LIMITS.heading,
      input: LIMITS.input,
      conditionValues: LIMITS.conditionValues,
      rows: LIMITS.rows,
      inputs: MAX_INPUTS,
      sourceMappings: MAX_SOURCE_MAPPINGS,
    });
    expect(ID_PATTERN.test("a b")).toBe(false);
  });

  it("maps each kind's keys onto fields the contract's SectionPlan has", () => {
    const camel = (key: string) => key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    const spelled: Record<string, string> = { source_mapping: "sourceMapping", human_review_trigger: "reviewTrigger" };
    const fields = Object.keys(SectionPlan.shape);
    for (const key of Object.values(KIND_KEYS).flat()) expect(fields).toContain(spelled[key] ?? camel(key));
    expect(fields).toContain("appliesWhen");
  });
});
