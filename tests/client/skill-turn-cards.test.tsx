// @vitest-environment jsdom
// The cards under a Builder reply (components/SkillTurnCards.tsx): each card type in each state, the answers they
// post, and the chat request those answers become (lib/client/backend.ts).
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillTurnCards } from "@/components/SkillTurnCards";
import { stateText, turnCards } from "@/components/turnCards";
import { backend } from "@/lib/client/backend";
import type { TurnPendingConfirmation, TurnSuggestion } from "@/shared/api/skills";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Synthetic entries for an invented brief (study QZ-4471).
const suggestion = (over: Partial<TurnSuggestion>): TurnSuggestion => ({
  id: "t3:sg-1",
  target: "outline",
  proposal: "Use the template's 3 sections as the outline.",
  reason: "The template has numbered headings.",
  evidence_ref: "Brief_template.docx",
  requires_confirmation: true,
  status: "open",
  action: "template_outline",
  outline: ["1. Visit", "2. Findings", "3. Actions"],
  ...over,
});

const change = (over: Partial<TurnPendingConfirmation>): TurnPendingConfirmation => ({
  id: "t3:pc-1",
  field: "document_type",
  section: "",
  from: "Visit report",
  to: "Site visit brief",
  reason: "Taken from your message.",
  status: "open",
  ...over,
});

function renderCards(message: { suggestions?: TurnSuggestion[]; pending_confirmations?: TurnPendingConfirmation[] }, options: { latest?: boolean; busy?: boolean } = {}) {
  const onAnswer = vi.fn();
  const view = render(<SkillTurnCards message={message} latest={options.latest ?? true} busy={options.busy ?? false} onAnswer={onAnswer} />);
  return { ...view, onAnswer };
}

describe("a suggestion card", () => {
  it("shows the proposal, its outline, reason and evidence, and accepts or declines it by id", () => {
    const { onAnswer } = renderCards({ suggestions: [suggestion({})] });
    const card = screen.getByRole("group", { name: "Proposal: Use the template's 3 sections as the outline." });
    expect(within(card).getByText("2. Findings")).toBeTruthy();
    expect(within(card).getByText("The template has numbered headings.")).toBeTruthy();
    expect(within(card).getByText("From Brief_template.docx")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ accept: ["t3:sg-1"] });
    fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ decline: ["t3:sg-1"] });
  });

  it("leaves the run offer to the chat's own Run button", () => {
    const { container } = renderCards({ suggestions: [suggestion({ id: "t3:sg-run", action: "run", proposal: "Run the skill on its input documents." })] });
    expect(container.innerHTML).toBe("");
  });

  it("is disabled while the chat is busy", () => {
    renderCards({ suggestions: [suggestion({})], pending_confirmations: [change({})] }, { busy: true });
    for (const button of screen.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a confirmation card", () => {
  it("shows the field, from and to and the reason, and posts Yes and No by id", () => {
    const { onAnswer } = renderCards({ pending_confirmations: [change({})] });
    const card = screen.getByRole("group", { name: "Change to confirm: Document type" });
    expect(card.textContent).toContain("Document type: Visit report → to Site visit brief");
    expect(within(card).getByText("Taken from your message.")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ accept: ["t3:pc-1"] });
    fireEvent.click(within(card).getByRole("button", { name: "No" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ decline: ["t3:pc-1"] });
  });

  it("asks holds that disagree as one choice: one of them, or neither", () => {
    const { onAnswer } = renderCards({
      pending_confirmations: [
        change({ id: "t3:pc-1", to: "Site visit brief" }),
        change({ id: "t3:pc-2", to: "Monitoring visit letter", reason: "Named in the template." }),
        change({ id: "t3:pc-3", field: "name", from: "Untitled skill", to: "QZ-4471 brief" }),
      ],
    });
    const choice = screen.getByRole("group", { name: "Choose: Document type" });
    expect(within(choice).getByText("Now: Visit report")).toBeTruthy();
    fireEvent.click(within(choice).getByRole("button", { name: "Use Monitoring visit letter" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ accept: ["t3:pc-2"] });
    fireEvent.click(within(choice).getByRole("button", { name: "Keep it as it is" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ decline: ["t3:pc-1", "t3:pc-2"] });
    // The name change is not part of the choice.
    expect(screen.getByRole("group", { name: "Change to confirm: Skill name" })).toBeTruthy();
  });
});

describe("the author prompts card", () => {
  const prompts = [
    change({ id: "t3:pc-4", field: "input_section", section: "Visit date", from: "", to: "visit_date", metadata: { question: "When was the visit?" } }),
    change({ id: "t3:pc-5", field: "structuring_question", from: "", to: "Who reads this brief?" }),
  ];

  it("lists what the skill will ask the author, and answers them together", () => {
    const { onAnswer } = renderCards({ pending_confirmations: prompts });
    const card = screen.getByRole("group", { name: "Questions the skill will ask the author" });
    expect(within(card).getByText("The skill will ask the author:")).toBeTruthy();
    expect(card.textContent).toContain("Visit date: When was the visit?");
    expect(card.textContent).toContain("Before drafting: Who reads this brief?");
    fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ accept: ["t3:pc-4", "t3:pc-5"] });
    fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ decline: ["t3:pc-4", "t3:pc-5"] });
  });

  it("shows each prompt's state, with no buttons, once answered", () => {
    renderCards({ pending_confirmations: prompts.map((item) => ({ ...item, status: "accepted" })) }, { latest: false });
    expect(screen.getAllByText("Accepted")).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("older and answered entries", () => {
  it("show their state quietly and take no answer", () => {
    renderCards(
      {
        suggestions: [suggestion({ id: "t1:sg-1", status: "accepted" }), suggestion({ id: "t1:sg-2", proposal: "Use the standard guardrails.", status: "declined", action: "" })],
        pending_confirmations: [change({ id: "t1:pc-1", status: "lapsed" }), change({ id: "t1:pc-2", field: "name", status: "carried" }), change({ id: "t1:pc-3", field: "template", to: "T.docx", status: "open" })],
      },
      { latest: false },
    );
    for (const text of ["Accepted", "Not taken", "Passed over", "Asked again in a later reply", "Not answered"]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("on the latest reply, an entry deferred behind a choice says it is asked next", () => {
    expect(stateText("pending", true)).toBe("Asked next");
    expect(stateText("open", true)).toBe("");
    // A choice is only offered on the latest reply.
    expect(turnCards({ pending_confirmations: [change({ id: "a" }), change({ id: "b", to: "Other" })] }, false).choices).toEqual([]);
  });
});

describe("a hold whose field changed since it was proposed", () => {
  it("says it no longer applies and what the field is now, with no buttons, even on the latest reply", () => {
    renderCards({ pending_confirmations: [change({ id: "t3:pc-9", status: "lapsed", now: "Clinical protocol" })] });
    expect(screen.getByText("No longer applies: Document type is now Clinical protocol")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("the chat request a card answer becomes", () => {
  it("posts the ids with no text", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ skill: {} }), { status: 200, headers: { "content-type": "application/json" } }));
    await backend.postSkillSessionMessage("sks-1", { text: "", model: "gemini-3.8-flash", retry: false, accept: [], decline: ["t3:pc-1"] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/skill-sessions/sks-1/messages");
    expect(JSON.parse(String(init.body))).toEqual({ text: "", model: "gemini-3.8-flash", retry: false, accept: [], decline: ["t3:pc-1"] });
  });
});
