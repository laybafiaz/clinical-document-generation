import { describe, expect, it } from "vitest";
import { allowedDecisions, askedCountsFrom, computeIntake, heldPrompts, latestDecisions, MAX_ASKS, nextAsk, promptBlock } from "@/lib/intake";
import { SkillRecord, type IntakeDecision, type IntakeItemId, type SkillFile } from "@/shared/api/skills";

// Synthetic skills only: the invented product XY-1234 and its invented study XY-1234-007.
const RULE = "**Expectation:** Summarise the stability results for each batch.\n**Sources:** the XY-1234 stability report\n**If missing:** Leave a visible placeholder.";
const file = (name: string, kind: string): SkillFile => ({ id: name, name, kind, stage: "creation", content_type: "docx", size: 1, uploaded_by: "" });
const decision = (item: string, kind: string, at = "2026-10-10T09:00:00.000Z"): IntakeDecision => ({ item, decision: kind, by: "maya.patel@example.com", at });

const FULL = {
  id: "s", name: "Stability Summary", document_type: "Stability summary", description: "Summarises XY-1234 stability for a filing.",
  guardrails: "Never invent a value.", do_not_use: "Not for clinical documents.", sections: [{ name: "Stability", content: RULE }],
};
const FULL_FILES = [file("xy-1234-stability.pdf", "reference"), file("layout.docx", "template"), file("example.docx", "training")];

const stateOf = (record: Record<string, unknown>, files: SkillFile[] = [], ledger: IntakeDecision[] = [], asked = {}) =>
  computeIntake(SkillRecord.parse({ id: "s", ...record }), files, ledger, asked);
const statusOf = (record: Record<string, unknown>, files: SkillFile[], ledger: IntakeDecision[], id: IntakeItemId) =>
  stateOf(record, files, ledger).items.find((item) => item.id === id)!;

describe("computeIntake: when an item is settled", () => {
  const cases: { name: string; record: Record<string, unknown>; files?: SkillFile[]; ledger?: IntakeDecision[]; item: IntakeItemId; status: string; source?: string | null }[] = [
    { name: "guardrails answered in words, no regex phrase", record: { guardrails: "Don't make anything up." }, item: "guardrails", status: "satisfied", source: "record" },
    { name: "guardrails empty", record: {}, item: "guardrails", status: "unsatisfied" },
    { name: "guardrails: the standard rules accepted", record: {}, ledger: [decision("guardrails", "confirmed")], item: "guardrails", status: "satisfied", source: "default" },
    { name: "does-not-do in the colleague's words", record: { do_not_use: "It is only for stability sections." }, item: "does_not_do", status: "satisfied" },
    { name: "does-not-do declined", record: {}, ledger: [decision("does_not_do", "declined")], item: "does_not_do", status: "declined", source: "decision" },
    { name: "template file bound", record: {}, files: [file("layout.docx", "template")], item: "template", status: "satisfied", source: "file" },
    { name: "no template recorded", record: {}, ledger: [decision("template", "no_template")], item: "template", status: "satisfied", source: "decision" },
    { name: "template declined is not a decision the item takes", record: {}, ledger: [decision("template", "declined")], item: "template", status: "unsatisfied" },
    { name: "a file named like a template is proposed, not bound", record: {}, files: [file("SOP_Template.docx", "reference")], item: "template", status: "proposed" },
    { name: "document type set", record: { document_type: "Stability summary" }, item: "document_type", status: "satisfied" },
    { name: "name still untitled", record: { name: "Untitled skill 2" }, item: "name", status: "unsatisfied" },
    { name: "name proposed from the type", record: { name: "Untitled skill", document_type: "Stability summary" }, item: "name", status: "proposed" },
    { name: "a section rule with no if-missing line", record: { sections: [{ name: "Stability", content: "**Expectation:** Summarise each batch.\n**Sources:** the stability report" }] }, item: "section_rules", status: "unsatisfied" },
    { name: "a short rule with an if-missing line, no length test", record: { sections: [{ name: "Stability", content: "**Expectation:** Batches.\n**If missing:** Blank." }] }, item: "section_rules", status: "satisfied" },
    { name: "sources from a source_mapping", record: { sections: [{ name: "Stability", content: "**Expectation:** Batches.", metadata: { source_mapping: [{ source: "stability report" }] } }] }, item: "section_sources", status: "satisfied" },
    { name: "rules do not apply to input sections", record: { sections: [{ name: "Study phase", content: "", metadata: { kind: "input", input_key: "study_phase" } }] }, item: "section_rules", status: "not_applicable" },
    { name: "a section handed to a sub skill takes its rule from the sub skill", record: { sections: [{ name: "Stability", content: RULE }, { name: "PK table", content: "", metadata: { sub_skill: "xy-1234-pk-table" } }] }, item: "section_rules", status: "satisfied" },
    { name: "a section handed to a sub skill takes its sources from the sub skill", record: { sections: [{ name: "Stability", content: RULE }, { name: "PK table", content: "", metadata: { sub_skill: "xy-1234-pk-table" } }] }, item: "section_sources", status: "satisfied" },
    { name: "no conditional section", record: FULL, item: "conditions", status: "not_applicable" },
    {
      name: "a condition generation would decide",
      record: { sections: [{ name: "Stability", content: RULE }, { name: "Commitments", content: RULE, metadata: { applies_when: { field: "stability", one_of: ["Ongoing"] } } }] },
      item: "conditions",
      status: "unsatisfied",
    },
    {
      name: "a condition the author decides",
      record: { sections: [{ name: "Phase", content: "", metadata: { kind: "input", input_key: "study_phase" } }, { name: "Efficacy", content: RULE, metadata: { applies_when: { field: "phase", one_of: ["3"] } } }] },
      item: "conditions",
      status: "satisfied",
    },
    { name: "author inputs with a wrongly declared section", record: { sections: [{ name: "Phase", content: "", metadata: { kind: "input" } }] }, item: "author_inputs", status: "unsatisfied" },
    { name: "output example declined", record: {}, ledger: [decision("output_example", "declined")], item: "output_example", status: "declined" },
    { name: "a test input file", record: {}, files: [file("xy-1234-stability.pdf", "reference")], item: "test_inputs", status: "satisfied" },
    { name: "a template is not a test input", record: {}, files: [file("layout.docx", "template")], item: "test_inputs", status: "unsatisfied" },
  ];
  it.each(cases)("$name", ({ record, files = [], ledger = [], item, status, source }) => {
    const found = statusOf(record, files, ledger, item);
    expect(found.status).toBe(status);
    if (source !== undefined) expect(found.source).toBe(source);
  });

  it("settles every item of a complete skill", () => {
    const state = stateOf(FULL, FULL_FILES);
    expect(state.items.filter((item) => item.status !== "satisfied" && item.status !== "not_applicable")).toEqual([]);
    expect(state.next).toBeNull();
    expect(state.open_for_submit).toEqual([]);
  });
});

describe("the ledger", () => {
  it("lets the latest decision on an item win, and ignores what this build does not know", () => {
    const ledger = [decision("does_not_do", "declined", "1"), decision("does_not_do", "confirmed", "2"), decision("colour", "confirmed", "3"), decision("template", "maybe", "4")];
    expect(latestDecisions(ledger)).toEqual({ does_not_do: { decision: "confirmed", by: "maya.patel@example.com", at: "2" } });
    expect(statusOf({}, [], ledger, "does_not_do").status).toBe("unsatisfied");
  });

  it("lets a value win over an earlier decline", () => {
    expect(statusOf({ do_not_use: "Not for labels." }, [], [decision("does_not_do", "declined")], "does_not_do").status).toBe("satisfied");
  });

  it("never lets an item that holds review be declined", () => {
    for (const id of ["template", "section_rules", "section_sources", "author_inputs", "conditions", "guardrails"] as IntakeItemId[]) {
      expect(allowedDecisions(id)).not.toContain("declined");
    }
    expect(allowedDecisions("template")).toEqual(["confirmed", "no_template"]);
  });

  const naCases: { item: IntakeItemId; accepts: boolean }[] = [
    { item: "output_example", accepts: true },
    { item: "does_not_do", accepts: true },
    { item: "test_inputs", accepts: true },
    { item: "conditions", accepts: true },
    { item: "template", accepts: false },
    { item: "section_rules", accepts: false },
    { item: "section_sources", accepts: false },
    { item: "author_inputs", accepts: false },
    { item: "guardrails", accepts: false },
    { item: "document_type", accepts: false },
    { item: "purpose", accepts: false },
    { item: "outline", accepts: false },
    { item: "name", accepts: false },
  ];
  it.each(naCases)("not_applicable on $item: accepted $accepts", ({ item, accepts }) => {
    expect(allowedDecisions(item).includes("not_applicable")).toBe(accepts);
    const settled = statusOf({}, [], [decision(item, "not_applicable")], item).status;
    if (accepts) expect(settled).toBe("not_applicable");
    else expect(settled).not.toBe("not_applicable");
  });

  it("never lets 'not applicable' settle conditions while a conditional section is undecided", () => {
    const record = { sections: [{ name: "Stability", content: RULE }, { name: "Commitments", content: RULE, metadata: { applies_when: { field: "stability", one_of: ["Ongoing"] } } }] };
    expect(statusOf(record, [], [decision("conditions", "not_applicable")], "conditions").status).toBe("unsatisfied");
  });
});

describe("nextAsk", () => {
  it("asks in order: the document type, then the template, then the rest", () => {
    const order: IntakeItemId[] = [];
    let record: Record<string, unknown> = { name: "Untitled skill" };
    const ledger: IntakeDecision[] = [];
    const fills: Partial<Record<IntakeItemId, () => void>> = {
      document_type: () => (record = { ...record, document_type: "Stability summary" }),
      template: () => ledger.push(decision("template", "no_template")),
      purpose: () => (record = { ...record, description: "For a filing." }),
      outline: () => (record = { ...record, sections: [{ name: "Stability", content: RULE }] }),
      output_example: () => ledger.push(decision("output_example", "declined")),
      guardrails: () => (record = { ...record, guardrails: "Don't make anything up." }),
      does_not_do: () => ledger.push(decision("does_not_do", "declined")),
      name: () => (record = { ...record, name: "Stability Summary" }),
      test_inputs: () => ledger.push(decision("test_inputs", "declined")),
    };
    for (let step = 0; step < 20; step += 1) {
      const next = nextAsk(stateOf(record, [], ledger));
      if (!next) break;
      order.push(next.id);
      fills[next.id]!();
    }
    expect(order).toEqual(["document_type", "template", "purpose", "outline", "output_example", "guardrails", "does_not_do", "name", "test_inputs"]);
  });

  it("never returns a satisfied, declined or not-applicable item", () => {
    const state = stateOf({ ...FULL, do_not_use: "" }, FULL_FILES, [decision("does_not_do", "declined")]);
    expect(nextAsk(state)).toBeUndefined();
  });

  it("stops asking an item asked MAX_ASKS times", () => {
    const asked = { document_type: { count: MAX_ASKS, last_turn: 2 } };
    const state = stateOf({ name: "Untitled skill" }, [], [], asked);
    expect(nextAsk(state)?.id).toBe("template");
    expect(state.items[0]).toMatchObject({ id: "document_type", status: "unsatisfied", asked: { count: MAX_ASKS, last_turn: 2 } });
  });

  it("asks a proposed item with its proposal", () => {
    const state = stateOf({ ...FULL }, [file("SOP_Template.docx", "reference"), file("example.docx", "training")]);
    expect(nextAsk(state)).toMatchObject({ id: "template", status: "proposed", question: "Is SOP_Template.docx the template for this document? If this document type has no template, tell me so." });
  });
});

describe("askedCountsFrom", () => {
  it("counts a structured turn's asks, and otherwise the item's question in the text", () => {
    const template = computeIntake(SkillRecord.parse({ id: "s" }), [], []).items.find((item) => item.id === "template")!.question;
    const counts = askedCountsFrom([
      { role: "user", text: template },
      { role: "assistant", text: `Noted.\n\n${template}` },
      { role: "assistant", text: "Which sections?", asks: ["outline"] },
      { role: "assistant", text: template, asks: [] },
    ]);
    expect(counts).toEqual({ template: { count: 1, last_turn: 1 }, outline: { count: 1, last_turn: 2 } });
  });
});

describe("promptBlock", () => {
  it("lists what to confirm, what to propose, what is open, the next question and what not to ask about", () => {
    const state = stateOf({ name: "Untitled skill", document_type: "Stability summary", guardrails: "Don't make anything up." }, [file("SOP_Template.docx", "reference")], [decision("does_not_do", "declined")]);
    const block = promptBlock(state);
    expect(block).toContain('- template (template): "SOP_Template.docx" because SOP_Template.docx is named like a template');
    expect(block).toContain("- purpose (purpose): from the document type, Stability summary");
    expect(block).toContain("Items still open:\n- outline (sections):");
    expect(block).toContain("Next question, if you ask one:\n- template (template): Is SOP_Template.docx the template");
    const dontAsk = block.slice(block.indexOf("Do not ask about these:"));
    expect(dontAsk).toContain("- document_type (what the skill writes): satisfied; Stability summary");
    expect(dontAsk).toContain("- guardrails (must-not-do rules): satisfied; Don't make anything up.");
    expect(dontAsk).toContain("- does_not_do (what this skill should not do): declined;");
    expect(dontAsk).toContain("- conditions (when sections apply): not_applicable;");
    expect(dontAsk).not.toContain("template (template)");
  });
});

describe("author_inputs while the latest reply holds prompts for the colleague's yes", () => {
  const held = (field: string, to: string, status: string, metadata?: Record<string, unknown>) => ({ id: `t1:${to}`, field, section: "", from: "", to, reason: "", status, ...(metadata ? { metadata } : {}) });
  const reply = (pending: ReturnType<typeof held>[]) => [
    { role: "user", text: "Ask the author for the XY-1234 study phase." },
    { role: "assistant", text: "Shall I ...?", pending_confirmations: pending },
  ];

  it("names the latest reply's open and deferred prompts, by question, never an accepted, lapsed or carried one, nor an older reply's", () => {
    const messages = reply([
      held("input_section", "study_phase", "open", { kind: "input", input_key: "study_phase", question: "Which study phase is this?" }),
      held("input_section", "batch_number", "pending"),
      held("structuring_question", "Is this an amendment?", "open"),
      held("structuring_question", "Which market?", "accepted"),
      held("input_section", "site", "lapsed"),
      held("document_type", "Protocol", "open"),
    ]);
    expect(heldPrompts(messages)).toEqual(["Which study phase is this?", "batch_number", "Is this an amendment?"]);
    expect(heldPrompts([...messages, { role: "assistant", text: "Done." }])).toEqual([]);
  });

  it("keeps an earlier reply's prompts held while only card answers followed it, and lets a typed message close them", () => {
    const earlier = reply([held("structuring_question", "Is this an amendment?", "open"), held("input_section", "batch_number", "accepted")]);
    const carded = [...earlier, { role: "user", text: "Accepted: add an input section.", kind: "answer" }, { role: "assistant", text: "Added it." }];
    expect(heldPrompts(carded)).toEqual(["Is this an amendment?"]);
    // A test run between them changes nothing.
    expect(heldPrompts([...carded, { role: "assistant", text: "I ran the skill.", kind: "run" }])).toEqual(["Is this an amendment?"]);
    // A typed message answers something else: the earlier reply is no longer answerable, whatever its stored status.
    expect(heldPrompts([...carded, { role: "user", text: "Use a formal tone." }, { role: "assistant", text: "Sure." }])).toEqual([]);
  });

  it("is a proposal naming them, though the sections declare nothing wrong, and is satisfied again once none is held", () => {
    const skill = SkillRecord.parse({ ...FULL });
    const hint = { heldPrompts: ["Which study phase is this?", "Is this an amendment?"] };
    const proposed = computeIntake(skill, FULL_FILES, [], {}, hint).items.find((item) => item.id === "author_inputs")!;
    expect(proposed).toMatchObject({ status: "proposed", proposable: true, proposal: { value: "Which study phase is this?, Is this an amendment?", reason: "the prompts you described in the chat" } });
    expect(proposed.value_summary).toBe("2 prompts you described not yet confirmed: Which study phase is this?, Is this an amendment?");
    expect(proposed.question).toBe("Shall the skill ask the author for these before drafting? Which study phase is this?, Is this an amendment?");
    const after = computeIntake(skill, FULL_FILES, [], {}, {}).items.find((item) => item.id === "author_inputs")!;
    expect(after).toMatchObject({ status: "satisfied", proposable: false });
  });
});

describe("a workbook is never proposed as the template", () => {
  it("whatever its name says, while a Word file of the same name is", () => {
    expect(statusOf({}, [file("Stability_Template.xlsx", "reference")], [], "template").status).toBe("unsatisfied");
    expect(statusOf({}, [file("Stability_Template.xlsx", "reference"), file("Stability_Template.docx", "reference")], [], "template")).toMatchObject({ status: "proposed" });
  });

  it("even when its metadata scored it like a template", () => {
    const files = [file("Layout template.xlsx", "reference")];
    const state = computeIntake(SkillRecord.parse({ id: "s" }), files, [], {}, { fileSignals: [{ name: "Layout template.xlsx", headings: 20, notes: 20, template: 0.95, training: 0.1 }] });
    expect(state.items.find((item) => item.id === "template")!.status).toBe("unsatisfied");
  });
});
