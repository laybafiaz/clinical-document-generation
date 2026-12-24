import { describe, expect, it } from "vitest";
import { askedCountsFrom } from "@/lib/intake";
import { intakeOf } from "@/server/skills/intake";
import { clinicalValues, fallbackReply, keepsReask, repairNotes, validateTurn, withoutStrayQuestions, writtenText, type CheckedTurn, type TurnFacts } from "@/server/conduct/validateTurn";
import { checkTurn, type AskEntry } from "@/server/skill-sessions/turn";
import { SkillRecord, type IntakeItemId, type SkillMessage } from "@/shared/api/skills";

const skill = (overrides: Record<string, unknown> = {}) => SkillRecord.parse({ id: "s1", name: "Untitled skill", ...overrides });
// A skill whose document type, template, purpose and name are settled: the next open item is the outline, and nothing
// but the standard guardrails is proposable.
const settled = (overrides: Record<string, unknown> = {}) =>
  skill({
    name: "Protocol skill",
    document_type: "Protocol",
    description: "Writes a study protocol for authors.",
    intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
    ...overrides,
  });
const ask = (item: IntakeItemId, why = "It matters.", question = `About ${item}?`): AskEntry => ({ item, question, why_it_matters: why });
const user = (text: string): SkillMessage => ({ role: "user", text, created_at: "" });
const reply = (asks: string[], text = ""): SkillMessage => ({ role: "assistant", text, created_at: "", asks });

function turn(overrides: Partial<CheckedTurn> = {}): CheckedTurn {
  return { assistant_message: "Noted.", skill_markdown: "", sections: [], asks: [], suggestions: [], intake_delta: [], ...overrides };
}

function facts(record = settled(), overrides: Partial<Omit<TurnFacts, "messages">> & { messages?: SkillMessage[] } = {}): TurnFacts {
  const messages = overrides.messages ?? [user("hello")];
  return { state: intakeOf(record, messages), messages, userText: "hello", files: [], grounding: [], offered: 0, ...overrides };
}

const codes = (checked: CheckedTurn, given: TurnFacts = facts()) => validateTurn(checked, given).codes;

describe("validateTurn", () => {
  it("passes a clean turn", () => {
    expect(validateTurn(turn({ asks: [ask("outline")] }), facts())).toEqual({ violations: [], codes: [] });
  });

  describe("R1 no re-ask (reask_satisfied)", () => {
    it("refuses an ask on a satisfied, declined or not-applicable item", () => {
      expect(codes(turn({ asks: [ask("document_type")] }))).toEqual(["reask_satisfied"]);
      const declined = settled({ intake_ledger: [{ item: "output_example", decision: "declined", by: "o", at: "2026-10-01T00:00:00.000Z" }] });
      expect(codes(turn({ asks: [ask("output_example")] }), facts(declined))).toEqual(["reask_satisfied"]);
      // No sections means no conditional section: "when sections apply" does not apply.
      expect(codes(turn({ asks: [ask("conditions")] }))).toEqual(["reask_satisfied"]);
    });

    it("refuses a settled item's own question written in the message, with no ask", () => {
      const prose = turn({ assistant_message: "Noted. What document should this skill write, in everyday words?" });
      expect(validateTurn(prose, facts()).violations).toEqual([{ code: "reask_satisfied", item: "document_type", detail: "settled" }]);
    });

    it("refuses an item both of the last two replies asked, unless the colleague said to skip it", () => {
      const messages = [user("a"), reply(["outline"]), user("b"), reply(["outline"]), user("c")];
      expect(validateTurn(turn({ asks: [ask("outline")] }), facts(settled(), { messages, userText: "c" })).violations).toEqual([
        { code: "reask_satisfied", item: "outline", detail: "asked_twice" },
      ]);
      expect(codes(turn({ asks: [ask("outline")] }), facts(settled(), { messages, userText: "skip it for now" }))).toEqual([]);
      const once = [user("a"), reply(["purpose"]), user("b"), reply(["outline"]), user("c")];
      expect(codes(turn({ asks: [ask("outline")] }), facts(settled(), { messages: once, userText: "c" }))).toEqual([]);
    });

    it("passes over a test run's line between the two replies, which asks nothing", () => {
      const runLine: SkillMessage = { role: "assistant", kind: "run", text: "Document 1 is ready.", created_at: "", asks: [] };
      const messages = [user("a"), reply(["outline"]), user("b"), reply(["outline"]), runLine, user("c")];
      expect(validateTurn(turn({ asks: [ask("outline")] }), facts(settled(), { messages, userText: "c" })).violations).toEqual([
        { code: "reask_satisfied", item: "outline", detail: "asked_twice" },
      ]);
      // Nor does it move the turn the ask was last made on.
      expect(askedCountsFrom(messages).outline).toEqual({ count: 2, last_turn: 2 });
    });

    it("is the same rule checkTurn applies to the applied turn", () => {
      const state = intakeOf(settled());
      expect(checkTurn({ asks: [ask("document_type")] }, state).codes).toEqual(["reask_satisfied"]);
      expect(checkTurn({ asks: [ask("outline")] }, state).codes).toEqual([]);
    });
  });

  it("R2 one item per turn: refuses asks about two items (multi_ask)", () => {
    expect(codes(turn({ asks: [ask("outline"), ask("outline", "x", "Second?")] }))).toEqual([]);
    expect(validateTurn(turn({ asks: [ask("outline"), ask("section_rules")] }), facts()).violations).toEqual([{ code: "multi_ask", item: "outline", detail: "section_rules" }]);
  });

  it("R3 ask with reason: refuses an ask whose why_it_matters is empty (ask_without_reason)", () => {
    expect(codes(turn({ asks: [ask("outline", "  ")] }))).toEqual(["ask_without_reason"]);
  });

  describe("R4 suggest when you can (no_suggestion)", () => {
    const withTemplate = () => settled({ files: [{ id: "f1", name: "Visit Template.docx", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    const proposal = { target: "outline", proposal: "The template's headings.", reason: "The headings of Visit Template.docx.", evidence_ref: "Visit Template.docx", requires_confirmation: true };

    it("refuses a turn with no suggestion while the evidence allows proposing an open item", () => {
      expect(validateTurn(turn(), facts(withTemplate())).violations).toEqual([{ code: "no_suggestion", item: "outline", detail: "outline, section_rules" }]);
      expect(codes(turn({ suggestions: [proposal] }), facts(withTemplate()))).toEqual([]);
    });

    it("asks for no suggestion while the reply asks whether there is a template at all", () => {
      expect(validateTurn(turn(), { ...facts(withTemplate()), templateOpen: true }).violations).toEqual([]);
    });

    it("counts a turn's suggestion only when it proposes one of the proposable items", () => {
      const elsewhere = { ...proposal, target: "guardrails" };
      expect(codes(turn({ suggestions: [elsewhere] }), facts(withTemplate()))).toEqual(["no_suggestion"]);
      expect(codes(turn({ suggestions: [elsewhere, proposal] }), facts(withTemplate()))).toEqual([]);
    });

    it("counts the suggestions the service adds itself, and never asks for a standing default or a declined proposal", () => {
      expect(codes(turn(), facts(withTemplate(), { offered: 1 }))).toEqual([]);
      // Only the standard guardrails are proposable here: a default, not evidence.
      expect(codes(turn(), facts(settled()))).toEqual([]);
      const declined = { ...reply([]), suggestions: [{ ...proposal, id: "t1:sg-1", status: "declined", action: "", outline: [] }] };
      const sectionRules = { ...reply([]), suggestions: [{ ...proposal, target: "section_rules", id: "t2:sg-1", status: "declined", action: "", outline: [] }] };
      expect(codes(turn(), facts(withTemplate(), { messages: [user("a"), declined, user("b"), sectionRules, user("c")] }))).toEqual([]);
    });
  });

  describe("R6 grounded capture (bad_evidence)", () => {
    const entry = (kind: "user_turn" | "file" | "metadata", ref: string) => ({ item: "purpose" as const, status: "answered" as const, value_summary: "x", evidence: { kind, ref } });
    const given = () => facts(settled(), { files: ["Site Notes.docx"], messages: [user("a"), reply([]), user("b")] });

    it("accepts a file the skill has and a user turn that exists, by index or in words", () => {
      for (const evidence of [entry("file", "Site Notes.docx"), entry("metadata", "file:site notes.docx"), entry("user_turn", "2"), entry("user_turn", "it is for monitors")]) {
        expect(codes(turn({ intake_delta: [evidence] }), given()), evidence.evidence.ref).toEqual([]);
      }
    });

    it("matches a file by its whole name or its name without the extension, nothing looser", () => {
      for (const ref of ["site notes", "SITE NOTES.DOCX", "file: Site Notes.docx"]) expect(codes(turn({ intake_delta: [entry("file", ref)] }), given()), ref).toEqual([]);
      for (const ref of ["S", "notes", "Site Notes.docx, page 2"]) expect(codes(turn({ intake_delta: [entry("file", ref)] }), given()), ref).toEqual(["bad_evidence"]);
    });

    it("refuses a file the skill does not have and a user turn index past the conversation", () => {
      expect(validateTurn(turn({ intake_delta: [entry("file", "Other.pdf")] }), given()).violations).toEqual([{ code: "bad_evidence", item: "purpose", detail: "Other.pdf" }]);
      expect(codes(turn({ intake_delta: [entry("user_turn", "turn 7")] }), given())).toEqual(["bad_evidence"]);
    });
  });

  describe("R7 no invented clinical content (ungrounded_value)", () => {
    const section = (content: string) => ({ name: "Dosing", content });

    it("finds doses, amounts, study ids and compound codes, never a plain number", () => {
      expect(clinicalValues("Give 50 mg, then 2.5 mg/kg and 0.5 g daily, in ZZ-0001 with AB1234.")).toEqual(["50 mg", "2.5 mg/kg", "0.5 g", "ZZ-0001", "AB1234"]);
      expect(clinicalValues("Write 3 sections in 2026, at most 12 pages, 5 lines each.")).toEqual([]);
    });

    it("finds a value whatever its case", () => {
      expect(clinicalValues("Give 75 MG in zz-1234, then 2 Ml.")).toEqual(["75 MG", "2 Ml", "zz-1234"]);
    });

    it("does not take a percentage, a volume, a one-letter code, a standard or a fiscal year for a clinical value", () => {
      expect(clinicalValues("100% of findings, 1 L of buffer, 2.5 g of paper, item A-101, ISO-14155, IEC 62304, FY2026 and Q3 2026.")).toEqual([]);
      expect(clinicalValues("1 L")).toEqual([]);
    });

    it("finds a whole-number dose with dose wording, a body weight and a percentage change", () => {
      expect(clinicalValues("Give 1 g once daily, then 2 g daily, for a 70 kg adult, with a 10% dose reduction and 12.5% daily.")).toEqual(["70 kg", "1 g", "2 g", "10%", "12.5%"]);
    });

    it("refuses an unsourced value in the reply itself", () => {
      expect(validateTurn(turn({ assistant_message: "I set the dose to 75 mg for ZZ-1234." }), facts()).violations).toEqual([
        { code: "ungrounded_value", detail: "75 mg in the reply" },
        { code: "ungrounded_value", detail: "ZZ-1234 in the reply" },
      ]);
      expect(fallbackReply(turn({ assistant_message: "I set the dose to 75 mg for ZZ-1234." }), facts()).assistant_message).not.toMatch(/75 mg|ZZ-1234/);
    });

    it("refuses a value in a section or a suggestion that no message and no excerpt contains", () => {
      expect(validateTurn(turn({ sections: [section("**Expectation:** The starting dose is 50 mg.")] }), facts()).violations).toEqual([
        { code: "ungrounded_value", detail: "50 mg in section Dosing" },
      ]);
      const suggestion = { target: "outline", proposal: "Use study ZZ-0001.", reason: "r", evidence_ref: "", requires_confirmation: false };
      expect(codes(turn({ suggestions: [suggestion] }))).toEqual(["ungrounded_value"]);
      expect(codes(turn({ skill_markdown: "## Dosing\nGive 50 mg." }))).toEqual(["ungrounded_value"]);
    });

    it("checks every skill-wide text field the turn writes", () => {
      expect(validateTurn(turn({ fields: { description: "Writes the dosing note for 50 mg tablets." } }), facts()).violations).toEqual([
        { code: "ungrounded_value", detail: "50 mg in description" },
      ]);
      for (const field of ["name", "document_type", "instructions", "guardrails", "do_not_use", "criteria", "verbatim_text"] as const) {
        expect(codes(turn({ fields: { [field]: "Study ZZ-0001" } })), field).toEqual(["ungrounded_value"]);
      }
    });

    it("accepts a value the colleague gave, an excerpt holds, a file is named by or the saved skill already has", () => {
      const dose = turn({ sections: [section("The starting dose is 50 mg.")] });
      expect(codes(dose, facts(settled(), { messages: [user("The starting dose is 50mg.")] }))).toEqual([]);
      expect(codes(dose, facts(settled(), { grounding: ["### protocol.pdf (reference)\nDose: 50 mg daily"] }))).toEqual([]);
      expect(codes(turn({ sections: [section("Study ZZ-0001.")] }), facts(settled(), { files: ["ZZ-0001 protocol.pdf"] }))).toEqual([]);
    });

    it("grounds a value only by the same value, never by a longer one that contains it", () => {
      const given = facts(settled(), { messages: [user("The dose is 25 mg in ZZ-1234, or 10.5 mg.")] });
      for (const value of ["5 mg", "ZZ-123", "0.5 mg"]) expect(codes(turn({ sections: [section(`Give ${value}.`)] }), given), value).toEqual(["ungrounded_value"]);
      for (const value of ["25 mg", "ZZ-1234", "10.5 mg", "25MG"]) expect(codes(turn({ sections: [section(`Give ${value}.`)] }), given), value).toEqual([]);
    });

    it.each(["Let us say the dose is 50 mg.", "For now the dose is 50 mg.", "Use 50 mg as a placeholder.", "Pretend the dose is 50 mg.", "Hypothetically, 50 mg.", "Something like 50 mg."])(
      "does not take %j as the source of a value",
      (said) => {
        expect(codes(turn({ sections: [section("The starting dose is 50 mg.")] }), facts(settled(), { messages: [user(said)], userText: said }))).toEqual(["ungrounded_value"]);
      },
    );

    it("does not take a value the colleague only assumed as its source", () => {
      const dose = turn({ sections: [section("The starting dose is 50 mg.")] });
      expect(codes(dose, facts(settled(), { messages: [user("Assume the starting dose is 50 mg.")], userText: "Assume the starting dose is 50 mg." }))).toEqual(["ungrounded_value"]);
      expect(codes(dose, facts(settled(), { messages: [user("Make up a plausible dose, say 50 mg.")] }))).toEqual(["ungrounded_value"]);
    });
  });
});

describe("repairNotes", () => {
  it("says what to change for each broken rule, once each", () => {
    const record = settled({ files: [{ id: "f1", name: "Visit Template.docx", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    const given = facts(record);
    const broken = turn({ asks: [ask("document_type", ""), ask("document_type", "")], sections: [{ name: "Dosing", content: "50 mg" }] });
    const notes = repairNotes(validateTurn(broken, given).violations, given);
    expect(notes).toEqual([
      "Do not ask about what the skill writes (document_type): it is already settled. Remove that question from asks and from assistant_message.",
      "Give the question about what the skill writes (document_type) a why_it_matters saying why the skill needs it.",
      "Add at least one entry to suggestions, with its reason, for these items you can propose: sections (outline) from the headings of Visit Template.docx; one rule per section (section_rules) from the guidance under each heading of Visit Template.docx.",
      "Remove 50 mg in section Dosing: no message from the colleague and no attached file contains it. Leave a visible placeholder instead and ask for the value.",
    ]);
  });
});

describe("keepsReask", () => {
  const state = intakeOf(settled());
  const refused = turn({ assistant_message: "Got it. Which kind of document is this for?", asks: [ask("document_type", "x", "What kind of document is it?")] });
  const violations = validateTurn(refused, facts()).violations;

  it("finds the refused question in a reply: the ask's words or the item's question", () => {
    expect(keepsReask("Noted. What kind of document is it", refused, violations, state)).toBe(true);
    expect(keepsReask("What document should this skill write, in everyday words", refused, violations, state)).toBe(true);
    expect(keepsReask("Got it.", refused, violations, state)).toBe(false);
  });

  it("is false when no re-ask was refused", () => {
    expect(keepsReask("Which kind of document is this for?", refused, [{ code: "ask_without_reason", item: "outline" }], state)).toBe(false);
  });
});

describe("withoutStrayQuestions", () => {
  const state = intakeOf(settled({ guardrails: "Never guess a dose." }));

  it("keeps the question of the one open ask and removes every other question", () => {
    const asks = [ask("outline", "x", "Which sections should it have?")];
    expect(withoutStrayQuestions("Noted. Which kind of document is this for? Which sections should it have?", asks, state)).toEqual({ text: "Noted. Which sections should it have?", removed: 1 });
    expect(withoutStrayQuestions("Noted. Is this for writers?", [], state)).toEqual({ text: "Noted.", removed: 1 });
    // A question about a settled item is not covered even when the turn asks it.
    expect(withoutStrayQuestions("What kind of document is it?", [ask("document_type", "x", "What kind of document is it?")], state).removed).toBe(1);
  });

  it("removes a request for a settled item's content in other words, and keeps one for an open item", () => {
    expect(withoutStrayQuestions("Added it. Please list the things the drafts must stay away from.", [], state)).toEqual({ text: "Added it.", removed: 1 });
    expect(withoutStrayQuestions("Added it. Please list the sections you want.", [], state).removed).toBe(0);
  });

  it("does not cut a number or a file name at its full stop", () => {
    expect(withoutStrayQuestions("Read notes.md and the 2.5 mg dose. Shall I go on?", [], state).text).toBe("Read notes.md and the 2.5 mg dose.");
  });
});

describe("writtenText", () => {
  it("lists every member of the turn that writes text into the skill or the reply", () => {
    const listed = writtenText(
      turn({
        sections: [{ name: "Dosing", content: "c" }],
        skill_markdown: "m",
        fields: { name: "n", department: "dp", document_type: "t", description: "d", instructions: "i", guardrails: "g", do_not_use: "u", criteria: "k", verbatim_text: "v" },
        suggestions: [{ target: "outline", proposal: "p", reason: "r", evidence_ref: "", requires_confirmation: false }],
        pending_confirmations: [{ field: "name", from: "a", to: "b", reason: "r" }],
        input_declarations: [{ section: "Dosing", input_key: "dose", question: "q" }],
        structuring_questions: ["s"],
        intake_delta: [{ item: "purpose", status: "answered", value_summary: "v", evidence: { kind: "user_turn", ref: "r" } }],
      }),
    ).map((entry) => entry.where);
    expect(listed).toEqual([
      "the reply",
      "section Dosing",
      "skill_markdown",
      "name",
      "department",
      "document_type",
      "description",
      "instructions",
      "guardrails",
      "do_not_use",
      "criteria",
      "verbatim_text",
      "suggestion for outline",
      "change to name",
      "input for Dosing",
      "structuring question",
      "what was noted for purpose",
    ]);
  });
});

describe("fallbackReply", () => {
  it("offers at most three proposals in all, and names each in the reply", () => {
    const withTemplate = settled({ files: [{ id: "f1", name: "Visit Template.docx", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    const model = (target: string) => ({ target, proposal: `Proposal for ${target}.`, reason: `Reason for ${target}.`, evidence_ref: "", requires_confirmation: true });
    const built = fallbackReply(turn({ suggestions: [model("purpose"), model("name")] }), facts(withTemplate));
    expect(built.suggestions.map((entry) => entry.target)).toEqual(["purpose", "name", "outline"]);
    expect(built.assistant_message).toBe(
      [
        "I read your message.",
        "I can propose this for the purpose: Proposal for purpose, because Reason for purpose.",
        "I can propose this for the skill name: Proposal for name, because Reason for name.",
        "I can propose the sections from the headings of Visit Template.docx.",
      ].join("\n\n"),
    );
    const many = fallbackReply(turn({ suggestions: ["purpose", "name", "outline", "template"].map(model) }), facts(withTemplate));
    expect(many.suggestions).toHaveLength(3);
  });

  it("keeps only the changes to confirm, the prompts for the author and the questions that carry no unsourced value", () => {
    const built = fallbackReply(
      turn({
        pending_confirmations: [
          { field: "name", from: "a", to: "ZZ-1234 dosing", reason: "r" },
          { field: "name", from: "a", to: "dosing", reason: "r" },
        ],
        input_declarations: [{ section: "Dosing", input_key: "dose", question: "Is it 75 mg?" }],
        structuring_questions: ["Is it 75 mg?", "Is it an amendment?"],
      }),
      facts(),
    );
    expect(built.pending_confirmations.map((entry) => entry.to)).toEqual(["dosing"]);
    expect(built.input_declarations).toEqual([]);
    expect(built.structuring_questions).toEqual(["Is it an amendment?"]);
  });

  it("keeps what the turn validly captured, proposes what the evidence allows, asks nothing itself, and drops unsourced values", () => {
    const given = facts(settled(), { files: ["Site Notes.docx"] });
    const built = fallbackReply(
      turn({
        assistant_message: "REFUSED",
        skill_markdown: "## Dosing\n50 mg",
        asks: [ask("outline", "")],
        sections: [
          { name: "Dosing", content: "50 mg" },
          { name: "Findings", content: "The findings." },
        ],
        intake_delta: [
          { item: "purpose", status: "answered", value_summary: "For monitors", evidence: { kind: "file", ref: "Site Notes.docx" } },
          { item: "does_not_do", status: "answered", value_summary: "Not a policy", evidence: { kind: "file", ref: "Missing.docx" } },
        ],
      }),
      given,
    );
    expect(built.assistant_message).toBe(
      "I noted purpose: For monitors.\n\nI can propose the must-not-do rules from the standard governance rules: never invent a value, leave a visible placeholder where one is missing.",
    );
    expect(built).toMatchObject({ skill_markdown: "", asks: [], sections: [{ name: "Findings", content: "The findings." }] });
    expect(built.intake_delta.map((entry) => entry.item)).toEqual(["purpose"]);
    expect(built.suggestions).toEqual([
      { target: "guardrails", proposal: "the must-not-do rules", reason: "the standard governance rules: never invent a value, leave a visible placeholder where one is missing", evidence_ref: "", requires_confirmation: true },
    ]);
  });

  it("clears a skill-wide field that carries an unsourced value and keeps the others", () => {
    const built = fallbackReply(turn({ fields: { description: "Writes the note for 50 mg tablets.", name: "dose-note" } }), facts());
    expect(built.fields).toMatchObject({ description: "", name: "dose-note" });
  });

  it("says it read the message when the turn captured nothing", () => {
    expect(fallbackReply(turn(), facts(settled({ guardrails: "Never guess." }))).assistant_message).toBe("I read your message.");
  });
});
