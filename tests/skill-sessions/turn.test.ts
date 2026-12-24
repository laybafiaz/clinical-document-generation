import { describe, expect, it } from "vitest";
import { intakeOf } from "@/server/skills/intake";
import { answerTo, checkTurn, planQuestion, readTurnV2, replyText, type AskEntry } from "@/server/skill-sessions/turn";
import { SkillRecord, type IntakeItemId } from "@/shared/api/skills";

const skill = (overrides: Record<string, unknown> = {}) => SkillRecord.parse({ id: "s1", name: "Untitled skill", ...overrides });
const ask = (item: IntakeItemId, question = `About ${item}?`): AskEntry => ({ item, question, why_it_matters: "It matters." });

describe("readTurnV2", () => {
  it("keeps the entries that match, drops the rest, and says so with one code", () => {
    const { turn, codes } = readTurnV2({
      asks: [ask("outline"), { item: "outline" }, { item: "nowhere", question: "?", why_it_matters: "" }],
      suggestions: "not a list",
      structuring_questions: ["Is this an amendment?", "  ", 3],
    });
    expect(turn.asks).toEqual([ask("outline")]);
    expect(turn.suggestions).toEqual([]);
    expect(turn.structuring_questions).toEqual(["Is this an amendment?"]);
    expect(codes).toEqual(["malformed_entry"]);
    expect(readTurnV2({}).codes).toEqual([]);
  });

  it("clips long text and keeps at most twelve entries of a list", () => {
    const { turn } = readTurnV2({ structuring_questions: Array.from({ length: 20 }, (_, i) => `Q${i} ${"x".repeat(900)}`) });
    expect(turn.structuring_questions).toHaveLength(12);
    expect(turn.structuring_questions[0].length).toBe(600);
  });
});

describe("checkTurn", () => {
  it("keeps up to two asks about one open item and drops an ask about another item", () => {
    const state = intakeOf(skill());
    const checked = checkTurn({ asks: [ask("document_type"), ask("document_type", "Second?"), ask("purpose")] }, state);
    expect(checked.asks.map((entry) => entry.question)).toEqual(["About document_type?", "Second?"]);
    expect(checked.dropped.map((entry) => entry.item)).toEqual(["purpose"]);
    expect(checked.codes).toEqual(["multi_ask"]);
  });

  it("drops an ask on a satisfied item (reask_satisfied) and one already asked twice (ask_limit)", () => {
    expect(checkTurn({ asks: [ask("document_type")] }, intakeOf(skill({ document_type: "Protocol" }))).codes).toEqual(["reask_satisfied"]);
    const asked = [1, 2].map(() => ({ role: "assistant", text: "", created_at: "", asks: ["document_type"] }));
    expect(checkTurn({ asks: [ask("document_type")] }, intakeOf(skill(), asked)).codes).toEqual(["ask_limit"]);
  });
});

describe("planQuestion and replyText", () => {
  it("prefers a confirmation, then the turn's ask, then the next open intake item", () => {
    const state = intakeOf(skill());
    const checked = checkTurn({ asks: [ask("purpose")] }, state);
    expect(planQuestion(state, checked, { question: "Shall I?", item: "document_type", confirms: [], deferred: [] })).toMatchObject({ question: "Shall I?", asked: ["document_type"], strip: ["About purpose?"], codes: ["ask_deferred"] });
    expect(planQuestion(state, checked, null)).toMatchObject({ question: "About purpose?", asked: ["purpose"], codes: [] });
    expect(planQuestion(state, checkTurn({ asks: [] }, state), null)).toMatchObject({ asked: ["document_type"], codes: [] });
  });

  it("removes a question the reply must not keep, adds the notes, and does not repeat the question it already ends with", () => {
    expect(replyText("Noted. About purpose?", "A note.", { question: "Shall I?", strip: ["About purpose?"] })).toBe("Noted.\n\nA note.\n\nShall I?");
    expect(replyText("Noted. Shall I?", "", { question: "Shall I?", strip: [] })).toBe("Noted. Shall I?");
    expect(replyText("", "", { question: "", strip: [] })).toBe("");
  });
});

describe("answerTo", () => {
  it.each([
    ["yes", "yes"],
    ["Yes please.", "yes"],
    ["ok, use them", "yes"],
    ["sounds good", "yes"],
    ["No thanks", "no"],
    ["keep it as it is", "no"],
    ["yes, but call it Dose table", null],
    ["Please add a safety section", null],
  ])("reads %j as %j", (text, expected) => {
    expect(answerTo(text)).toBe(expected);
  });
});
