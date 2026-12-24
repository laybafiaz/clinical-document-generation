// @vitest-environment jsdom
// The intake checklist beside the Skill Builder chat (components/SkillIntakeChecklist.tsx).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillIntakeChecklist } from "@/components/SkillIntakeChecklist";
import { BackendError, backend } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";
import type { IntakeItem, IntakeState } from "@/shared/api/skills";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Synthetic items for an invented skill.
const item = (over: Partial<IntakeItem>): IntakeItem => ({
  id: "purpose",
  label: "purpose",
  question: "What is it for?",
  why_it_matters: "The purpose tells the drafter what to achieve.",
  required: "always",
  status: "unsatisfied",
  value_summary: "",
  source: null,
  evidence_ref: "",
  asked: { count: 0, last_turn: null },
  proposable: false,
  proposal: null,
  decision: null,
  ...over,
});

const state = (): IntakeState => ({
  items: [
    item({ id: "document_type", label: "what the skill writes", status: "satisfied", value_summary: "Clinical summary", source: "user_turn" }),
    item({ id: "template", label: "template", required: "for_submit", status: "proposed", value_summary: "Template_XY1234.docx", source: "file", evidence_ref: "files:Template_XY1234.docx", proposal: { value: "Template_XY1234.docx", reason: "named like a template" } }),
    item({ id: "output_example", label: "output example", required: "recommended", status: "unsatisfied", proposal: { value: "", reason: "a draft only" } }),
    item({ id: "does_not_do", label: "what it does not do", required: "recommended", status: "unsatisfied" }),
  ],
  next: "template",
  open_for_submit: ["template"],
});

describe("the intake checklist", () => {
  it("shows each item with its status, value and source, in the server's order, and marks submission and next", () => {
    const { container } = render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={() => {}} />);
    const rows = Array.from(container.querySelectorAll("[data-intake-item]"));
    expect(rows.map((row) => row.getAttribute("data-intake-item"))).toEqual(["document_type", "template", "output_example", "does_not_do"]);
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Proposed")).toBeTruthy();
    expect(screen.getByText("from your message")).toBeTruthy();
    expect(screen.getByText("from Template_XY1234.docx")).toBeTruthy();
    expect(screen.getAllByText("Needed before review")).toHaveLength(1);
    expect(container.querySelector("[data-next='true']")?.getAttribute("data-intake-item")).toBe("template");
  });

  it("records no template, and replaces the state with the reply", async () => {
    const reply: IntakeState = { ...state(), next: "does_not_do", open_for_submit: [] };
    const record = vi.spyOn(backend, "recordIntakeDecision").mockResolvedValue(reply);
    const onState = vi.fn();
    render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={onState} />);
    fireEvent.click(screen.getByRole("button", { name: "This document type has no template" }));
    await waitFor(() => expect(onState).toHaveBeenCalledWith(reply));
    expect(record).toHaveBeenCalledWith("s1", "template", "no_template");
  });

  it("accepts a single proposed value, and offers only the decisions the server allows", async () => {
    render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={() => {}} />);
    const record = vi.spyOn(backend, "recordIntakeDecision").mockResolvedValue(state());
    expect(screen.getAllByRole("button", { name: "Accept" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(record).toHaveBeenCalledWith("s1", "template", "confirmed"));
    // output example and what it does not do may be left out; the template and document type may not.
    expect(screen.getAllByRole("button", { name: "Leave out" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "This document type has no template" })).toHaveLength(1);
  });

  it("disables the actions while a turn or upload is in flight", () => {
    render(<SkillIntakeChecklist skillId="s1" intake={state()} busy onState={() => {}} />);
    for (const button of screen.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the error as a toast and keeps the state", async () => {
    vi.spyOn(backend, "recordIntakeDecision").mockRejectedValue(new BackendError("The skill is busy.", 409, "skill_busy"));
    const error = vi.spyOn(toast, "error");
    const onState = vi.fn();
    render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={onState} />);
    fireEvent.click(screen.getByRole("button", { name: "This document type has no template" }));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(onState).not.toHaveBeenCalled();
  });

  it("renders nothing when the server sends no intake", () => {
    const { container } = render(<SkillIntakeChecklist skillId="s1" busy={false} onState={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the compact checklist under the composer", () => {
  it("is one collapsed summary line with the count of open items, and opens to the full checklist with its actions", async () => {
    const onToggle = vi.fn();
    const { container } = render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={() => {}} compact onToggle={onToggle} />);
    const details = container.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    // template (proposed), output example and what it does not do are open; the document type is done.
    expect(screen.getByText("What the skill still needs: 3")).toBeTruthy();

    const record = vi.spyOn(backend, "recordIntakeDecision").mockResolvedValue(state());
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(onToggle).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "This document type has no template" }));
    await waitFor(() => expect(record).toHaveBeenCalledWith("s1", "template", "no_template"));
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  });

  it("opens when the page asks, and highlights the items that hold SME review", () => {
    const { container } = render(<SkillIntakeChecklist skillId="s1" intake={state()} busy={false} onState={() => {}} compact expanded highlight={["template"]} />);
    expect((container.querySelector("details") as HTMLDetailsElement).open).toBe(true);
    expect(Array.from(container.querySelectorAll("[data-highlighted='true']")).map((row) => row.getAttribute("data-intake-item"))).toEqual(["template"]);
    expect(screen.getByRole("status").textContent).toContain("SME review starts once the highlighted items are settled.");
  });
});
