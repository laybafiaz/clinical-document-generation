import { describe, expect, it, vi } from "vitest";
import {
  authorNeeds,
  buildGenerationRequest,
  checkedInputs,
  planRuns,
  type CatalogSource,
  type GenerationInput,
} from "@/server/agents/request";
import { HttpError } from "@/server/errors";
import type { User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";

// A synthetic, published skill for the invented product XY-1234 whose sections declare every kind in their
// metadata: the person's inputs, a fixed value, a table read, and conditions decided by the skill, the author
// and generation.
const KINDS = [
  { name: "Applicant", content: "**Expectation:** The applicant, as entered.", metadata: { kind: "input", input_key: "applicant_name" } },
  { name: "Urgent", content: "**Expectation:** Whether review is urgent.", metadata: { kind: "fixed", fixed_value: "No" } },
  { name: "Strength", content: "**Expectation:** The XY-1234 strength.", metadata: { kind: "input", input_key: "strength" } },
  {
    name: "Composition",
    content: "**Expectation:** The XY-1234 tablet composition.\n**Sources:** CMC",
    metadata: { kind: "extract", table: "Table 1 Composition of XY-1234 tablets", column_input: "strength", exclude_rows: ["Total"] },
  },
  {
    name: "Expedited review",
    content: "**Expectation:** Why review is expedited.",
    metadata: { applies_when: { field: "urgent", one_of: ["Yes"] } },
  },
  {
    name: "Strength bridging",
    content: "**Expectation:** Bridge the XY-1234 strengths.\n**Sources:** Protocol",
    metadata: {
      applies_when: { field: "strength", one_of: ["10 mg"] },
      source_mapping: [{ source: "bridging study" }],
      human_review_trigger: "a new strength",
    },
  },
];

const skill = (sections: unknown[] = KINDS, overrides: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "skill-xy-1234-cpp",
    name: "XY-1234 CPP",
    status: "published",
    version: "1.0",
    document_type: "CPP",
    description: "Writes the XY-1234 certificate of pharmaceutical product.",
    instructions: "Insert the applicant's details exactly as entered.",
    sections,
    ...overrides,
  });

const user: User = {
  email: "sarah.chen@example.com",
  name: "Sarah Chen",
  persona: "document-creator",
  role: "Document Author",
  initials: "SC",
  status: "active",
  sub: "",
};

const LIBRARY: Record<string, string[]> = { "XY-1234-protocol": ["Protocol"], "XY-1234-cmc": ["CMC"] };
const catalog = vi.fn(async (docId: string): Promise<CatalogSource | null> =>
  Object.hasOwn(LIBRARY, docId) ? { doc_id: docId, labels: LIBRARY[docId] } : null,
);

const input = (overrides: Partial<GenerationInput> = {}): GenerationInput => ({
  skill: skill(),
  documentId: "doc-XY-1234-002",
  sourceDocIds: ["XY-1234-protocol", "XY-1234-cmc"],
  principal: user,
  correlationId: "corr-0002",
  catalog,
  principalSecret: "synthetic-session-secret-0123456789abcdef",
  ...overrides,
});

const build = async (given: GenerationInput) => (await buildGenerationRequest(given)).request;

const refusal = async (promise: Promise<unknown>): Promise<HttpError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error("expected a refusal");
};

// The refusal of a skill whose second section, "Broken", declares `metadata`.
const declaredWrongly = async (metadata: Record<string, unknown>, content = "**Expectation:** Write it.") => {
  const error = await refusal(build(input({ skill: skill([KINDS[0], { name: "Broken", content, metadata }]) })));
  expect(error).toMatchObject({ status: 422, code: "section_declared_wrongly", details: { sectionId: "broken" } });
  expect(error.message).toContain('"broken"');
  return error;
};

describe("a section's kind", () => {
  it("is sent with its fields, from the section's metadata", async () => {
    const { sections } = await build(input());
    expect(sections.map((s) => [s.id, s.kind])).toEqual([
      ["applicant", "input"],
      ["urgent", "fixed"],
      ["strength", "input"],
      ["composition", "extract"],
      ["expedited-review", "evidence"],
      ["strength-bridging", "evidence"],
    ]);
    expect(sections[0]).toMatchObject({ heading: "1. Applicant", inputKey: "applicant_name", sources: [] });
    expect(sections[1]).toMatchObject({ fixedValue: "No", sources: [] });
    expect(sections[3]).toMatchObject({
      table: "Table 1 Composition of XY-1234 tablets",
      columnInput: "strength",
      excludeRows: ["Total"],
      sources: ["XY-1234-cmc"],
    });
    expect(sections[4]).toMatchObject({ appliesWhen: { field: "urgent", oneOf: ["Yes"] }, sources: ["XY-1234-protocol", "XY-1234-cmc"] });
    expect(sections[5]).toMatchObject({
      appliesWhen: { field: "strength", oneOf: ["10 mg"] },
      sources: ["XY-1234-protocol"],
      sourceMapping: ["bridging study"],
      reviewTrigger: "a new strength",
    });
  });

  it("carries no other kind's field, no source and no mandatory text on an input or fixed section", async () => {
    const { sections } = await build(input());
    const others = ["mandatoryText", "sourceMapping", "reviewTrigger", "table", "column", "columnInput", "rows", "excludeRows", "appliesWhen"];
    for (const s of sections.slice(0, 2)) {
      for (const field of others) expect(s[field as keyof typeof s] ?? null).toBeNull();
      expect(s.sources).toEqual([]);
    }
    expect(sections[0].fixedValue ?? null).toBeNull();
    expect(sections[1].inputKey ?? null).toBeNull();
  });

  it("is evidence for a section without one, sent exactly as before", async () => {
    const plain = [
      { name: "Background", content: "**Expectation:** Summarise XY-1234.\n**Sources:** Protocol", metadata: { section_key: "background" } },
      { name: "Dosing", content: "**Expectation:** Describe the XY-1234 strengths." },
    ];
    const { sections } = await build(input({ skill: skill(plain) }));
    expect(sections).toEqual([
      { id: "background", heading: "1. Background", expectation: "Summarise XY-1234.", kind: "evidence", sources: ["XY-1234-protocol"], note: "" },
      { id: "dosing", heading: "2. Dosing", expectation: "Describe the XY-1234 strengths.", kind: "evidence", sources: ["XY-1234-protocol", "XY-1234-cmc"], note: "" },
    ]);
  });

  it("keeps a conditional section in the same run as the field that governs it", async () => {
    const { sections } = await build(input());
    const runs = planRuns(sections, 5);
    expect(runs.map((run) => run.length)).toEqual([1, 5]);
    const runOf = (id: string) => runs.findIndex((run) => run.some((s) => s.id === id));
    expect(runOf("strength-bridging")).toBe(runOf("strength"));
    expect(runOf("expedited-review")).toBe(runOf("urgent"));
  });
});

describe("a section declared wrongly", () => {
  it("is refused by its id rather than sent", async () => {
    const wrong: Record<string, unknown>[] = [
      { kind: "input" },
      { kind: "input", input_key: "bad\nkey" },
      { kind: "fixed" },
      { kind: "extract", table: "Table 1" },
      { kind: "extract", column: "5 mg" },
      { kind: "extract", table: "Table 1", column: "5 mg", column_input: "strength" },
      { kind: "extract", table: "Table 1", column: "5 mg", rows: ["a"], exclude_rows: ["b"] },
      { kind: "narrative" },
      { input_key: "applicant_name" },
      { kind: "fixed", fixed_value: "No", source_mapping: [{ source: "protocol" }] },
      { applies_when: { field: "nowhere", one_of: ["x"] } },
      { applies_when: { field: "broken", one_of: ["x"] } },
      { applies_when: { field: "applicant", one_of: [] } },
    ];
    for (const metadata of wrong) await declaredWrongly(metadata);
  });

  it("names a condition on a later section, on the section that carries it", async () => {
    const sections = [
      { name: "First", content: "**Expectation:** A.", metadata: { applies_when: { field: "second", one_of: ["x"] } } },
      { name: "Second", content: "**Expectation:** B." },
    ];
    const error = await refusal(build(input({ skill: skill(sections) })));
    expect(error).toMatchObject({
      code: "section_declared_wrongly",
      details: { sectionId: "first", problems: ["applies_when.field names a section that comes after this one"] },
    });
  });

  it("is refused for sources or mandatory text on a kind that takes none", async () => {
    const sourced = await declaredWrongly({ kind: "fixed", fixed_value: "No" }, "**Expectation:** Write it.\n**Sources:** Protocol");
    expect(sourced.details).toMatchObject({ problems: ['a section of kind "fixed" reads no **Sources:**'] });
    const mandatory = await declaredWrongly({ kind: "input", input_key: "k" }, '**Expectation:** Write it.\n**Mandatory text:** "XY-1234."');
    expect(mandatory.details).toMatchObject({ problems: ['a section of kind "input" takes no **Mandatory text:**'] });
    const extract = await declaredWrongly({ kind: "extract", table: "T", column: "c" }, '**Expectation:** Write it.\n**Mandatory text:** "XY-1234."');
    expect(extract.details).toMatchObject({ problems: ['a section of kind "extract" takes no **Mandatory text:**'] });
  });

  it("is described in the skill's key names, never by a value", async () => {
    const value = "x".repeat(4_001);
    const error = await declaredWrongly({ kind: "fixed", fixed_value: value });
    expect(error.message).toContain("fixed_value must be text");
    expect(error.message).not.toContain(value);
    expect(JSON.stringify(error.details)).not.toContain(value);
  });

  it("refuses a source_mapping past the contract's limit, by the skill's own key", async () => {
    // The metadata reader now holds this limit itself, so the refusal comes from it, not the contract backstop.
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ source: `mapping ${i}` }));
    const error = await declaredWrongly({ source_mapping: tooMany });
    expect((error.details as { problems: string[] }).problems).toEqual(["source_mapping must list at most 20 sources"]);
  });

  it("names a contract limit by the skill's own key, never the request's field", async () => {
    const trigger = await declaredWrongly({ human_review_trigger: "t".repeat(2_001) });
    expect((trigger.details as { problems: string[] }).problems[0]).toMatch(/^human_review_trigger: /);
    expect(trigger.message).not.toMatch(/reviewTrigger|sourceMapping/);
    expect(JSON.stringify(trigger.details)).not.toContain("t".repeat(50));
  });
});

describe("the person's inputs", () => {
  it("are sent as given, and as an empty object when there are none", async () => {
    const given = { applicant_name: "Example Pharma Ltd", strength: "10 mg" };
    expect((await build(input({ inputs: given }))).inputs).toEqual(given);
    expect((await build(input())).inputs).toEqual({});
  });

  it("are refused past the contract's limits, by key and never by value", () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, "v"]));
    expect(() => checkedInputs(many)).toThrow(expect.objectContaining({ code: "too_many_inputs" }));
    expect(() => checkedInputs({ "bad\nkey": "v" })).toThrow(expect.objectContaining({ code: "invalid_input_key", details: { count: 1 } }));
    const value = "y".repeat(4_001);
    let caught: unknown;
    try {
      checkedInputs({ strength: value });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ status: 422, code: "input_too_long", details: { keys: ["strength"] } });
    expect(JSON.stringify((caught as HttpError).details)).not.toContain(value);
    expect((caught as HttpError).message).not.toContain(value);
  });
});

describe("authorNeeds", () => {
  it("lists what the skill's sections need from the author, under the ids the request sends", () => {
    const needs = authorNeeds(skill(KINDS, { structuring_questions: ["Which XY-1234 strengths are filed?", " "] }));
    expect(needs).toEqual({
      inputs: [
        { key: "applicant_name", label: "1. Applicant", fills: ["applicant"], picksColumnOf: [], decides: [] },
        { key: "strength", label: "3. Strength", fills: ["strength"], picksColumnOf: ["composition"], decides: ["strength-bridging"] },
      ],
      conditions: [
        { section: "expedited-review", field: "urgent", oneOf: ["Yes"], decidedBy: "skill", applies: false },
        { section: "strength-bridging", field: "strength", oneOf: ["10 mg"], decidedBy: "author", inputKey: "strength" },
      ],
      structuringQuestions: ["Which XY-1234 strengths are filed?"],
      problems: [],
    });
  });

  it("lists a wrongly declared section as a problem instead of refusing", () => {
    const needs = authorNeeds(skill([{ name: "Applicant", content: "**Expectation:** As entered.", metadata: { kind: "input" } }]));
    expect(needs.problems).toEqual([{ section: "applicant", problem: 'kind "input" needs input_key' }]);
    expect(needs.inputs).toEqual([]);
  });
});
