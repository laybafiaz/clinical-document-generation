// @vitest-environment jsdom
// The compare dialog (components/SkillIterationCompare.tsx): by section, as text, against the output example, and the
// owner's pairing of a tester's run with their own. A tester sees only their own documents and none of the owner's parts.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillIterationCompare } from "@/components/SkillIterationCompare";
import { backend } from "@/lib/client/backend";
import type { SkillIteration } from "@/lib/skillOptimize";

const auth = vi.hoisted(() => ({ email: "maya.patel@example.invalid", name: "Maya Patel" }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.email ? { email: auth.email, name: auth.name } : null }) }));

beforeEach(() => {
  auth.email = "maya.patel@example.invalid";
  auth.name = "Maya Patel";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Synthetic: an invented skill for study QZ-4471.
const unit = (sectionId: string, heading: string, contentMd: string, over: Record<string, unknown> = {}) => ({
  sectionId, heading, kind: "evidence", status: "FILLED_CITED", contentMd, citations: [], note: "", agent: "", sources: [], sourceNote: "", hash: "h1", generatedIn: "", ...over,
});
const doc = (id: string, over: Record<string, unknown> = {}): SkillIteration =>
  ({ id, output: `Text of ${id}\nShared line`, rules: "Be brief.", guardrails: "", criteria: "", model: "m1", generated_by: "", test_inputs: "", input_files: ["csr.md"], created_at: `2026-10-0${id.length}`, ...over }) as unknown as SkillIteration;

const mine1 = doc("m1", { generated_for: "v1.1", engine: "agents", units: [unit("summary", "Study summary", "Forty adults.", { hash: "a" }), unit("safety", "Safety", "No deaths.")] });
const mine2 = doc("m2", {
  generated_for: "v1.2", engine: "agents", answers: { phase: "3" },
  units: [unit("summary", "Study summary", "Forty-two adults.", { hash: "b", citations: [{ sourceId: "upload:s1:csr.md", locator: "§2" }] }), unit("safety", "Safety", "No deaths.")],
});
const sarahs = doc("t1", {
  generated_by: "Sarah Chen", generated_by_email: "sarah.chen@example.invalid", generated_for: "v1.2", engine: "agents",
  units: [unit("summary", "Study summary", "Sarah's summary.", { hash: "b" }), unit("safety", "Safety", "No deaths.")],
});
const modelOne = doc("o1");
const modelTwo = doc("o2", { output: "Text of o2\nA different line" });

const open = (iterations: SkillIteration[], extra: Partial<Parameters<typeof SkillIterationCompare>[0]> = {}) =>
  render(<SkillIterationCompare iterations={iterations} ownerEmail="maya.patel@example.invalid" onClose={() => undefined} {...extra} />);

describe("by section", () => {
  it("aligns by section id and shows status, the content diff, citations, sources and why it changed", () => {
    open([mine1, mine2]);
    expect(screen.getByRole("button", { name: "By section", pressed: true })).toBeTruthy();
    const summary = document.querySelector('[data-section="summary"]') as HTMLElement;
    expect(summary.getAttribute("data-state")).toBe("changed");
    expect(within(summary).getByText("Forty-two adults.")).toBeTruthy();
    expect(within(summary).getByText("Forty adults.")).toBeTruthy();
    expect(within(summary).getByText("Why it changed")).toBeTruthy();
    expect(within(summary).getByText("The section was edited.")).toBeTruthy();
    // A changed answer is said once for the whole run, never on a section: the documents do not record which sections it decides.
    expect(within(summary).queryByText("An answer changed: phase.")).toBeNull();
    expect(screen.getByText("What changed for the whole run")).toBeTruthy();
    expect(screen.getByText("An answer changed: phase.")).toBeTruthy();
    expect(summary.textContent).toContain("Citations added: csr.md, §2");
    expect((document.querySelector('[data-section="safety"]') as HTMLElement).getAttribute("data-state")).toBe("unchanged");
  });

  it("shows each side's run context and marks what differs", () => {
    open([mine1, mine2]);
    const left = screen.getByLabelText("Left run context");
    const right = screen.getByLabelText("Right run context");
    expect(left.textContent).toContain("v1.1");
    expect(right.textContent).toContain("v1.2");
    expect(within(right).getByText("Skill version").textContent).toContain("Differs");
    expect(within(right).getByText("Answers").textContent).toContain("Differs");
    expect(within(right).getByText("Model").textContent).not.toContain("Differs");
    expect(right.textContent).toContain("phase: 3");
  });
});

describe("as text", () => {
  it("keeps the text compare for documents the model wrote in one call", () => {
    open([modelOne, modelTwo]);
    expect(screen.getByRole("button", { name: "As text", pressed: true })).toBeTruthy();
    expect(screen.getAllByText("Rules")).toHaveLength(2);
    expect(screen.getAllByText("Differs from the other side")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Against the output example" })).toBeNull();
  });

  it("falls back to the text compare, and says so, when one side has no sections", () => {
    open([mine1, modelOne]);
    expect(screen.getByRole("status").textContent).toContain("compared as text");
    expect(screen.getByRole("button", { name: "As text", pressed: true })).toBeTruthy();
  });
});

describe("against the output example", () => {
  const example = {
    file: { id: "f1", name: "Finished brief.docx" },
    sections: [{ heading: "1. Study summary", text: "Forty adults.\n\nOpen label." }, { heading: "Conclusions", text: "It worked." }],
    note: "",
  };

  it("sets the document against the example by heading, and offers it only with a skill", async () => {
    const read = vi.spyOn(backend, "skillExample").mockResolvedValue(example);
    open([mine1, mine2], { skillId: "s1" });
    fireEvent.click(screen.getByRole("button", { name: "Against the output example" }));
    await waitFor(() => expect(screen.getByText(/of Finished brief.docx are in the document/)).toBeTruthy());
    expect(read).toHaveBeenCalledWith("s1");
    expect(document.querySelector('[data-match="matched"]')?.textContent).toContain("Study summary");
    expect(document.querySelector('[data-match="missing"]')?.textContent).toContain("Conclusions");
    expect(document.querySelector('[data-match="extra"]')?.textContent).toContain("Safety");
  });

  it("explains an example that cannot be read, and a failed read", async () => {
    const read = vi.spyOn(backend, "skillExample").mockResolvedValue({ file: null, sections: [], note: "This skill has no output example." });
    open([mine1, mine2], { skillId: "s1" });
    fireEvent.click(screen.getByRole("button", { name: "Against the output example" }));
    await waitFor(() => expect(screen.getByText("This skill has no output example.")).toBeTruthy());
    cleanup();
    read.mockRejectedValue(new Error("Only the skill owner can change this skill."));
    open([mine1, mine2], { skillId: "s1" });
    fireEvent.click(screen.getByRole("button", { name: "Against the output example" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Only the skill owner"));
  });

  it("is not offered without a skill to read the example from", () => {
    open([mine1, mine2]);
    expect(screen.queryByRole("button", { name: "Against the output example" })).toBeNull();
  });
});

describe("a tester's run against the owner's", () => {
  it("lets the owner pair a tester's run on the right with their own on the left", () => {
    open([mine1, mine2, sarahs]);
    const pairing = screen.getByLabelText("Which documents") as HTMLSelectElement;
    fireEvent.change(pairing, { target: { value: "testers" } });
    const left = within(screen.getByLabelText("Left document")).getAllByRole("option").map((option) => option.textContent);
    const right = within(screen.getByLabelText("Right document")).getAllByRole("option").map((option) => option.textContent);
    expect(left).toHaveLength(2);
    expect(left.every((label) => /Document [12]/.test(label ?? ""))).toBe(true);
    expect(right).toHaveLength(1);
    expect(right[0]).toMatch(/Document 3/);
    expect(screen.getByLabelText("Right run context").textContent).toContain("Sarah Chen");
    expect(screen.getByText("Sarah's summary.")).toBeTruthy();
  });

  it("is not offered when there is no tester run, or no run of the owner's", () => {
    open([mine1, mine2]);
    expect(screen.queryByLabelText("Which documents")).toBeNull();
    cleanup();
    open([sarahs, { ...sarahs, id: "t22", generated_by_email: "sam.nguyen@example.invalid" } as SkillIteration]);
    expect(screen.queryByLabelText("Which documents")).toBeNull();
  });

  it("gives a tester only their own documents, with no pairing and no output example", () => {
    auth.email = "sarah.chen@example.invalid";
    auth.name = "Sarah Chen";
    // Even if the list held the creator's and another tester's runs, a tester's view lists only their own.
    const other = { ...sarahs, id: "t9", generated_by: "Sam Nguyen", generated_by_email: "sam.nguyen@example.invalid" } as SkillIteration;
    const second = { ...sarahs, id: "t12", created_at: "2026-10-12" } as SkillIteration;
    open([mine1, other, sarahs, second], { skillId: "s1" });
    const options = within(screen.getByLabelText("Left document")).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(screen.queryByLabelText("Which documents")).toBeNull();
    expect(screen.queryByRole("button", { name: "Against the output example" })).toBeNull();
    expect(document.body.textContent).not.toContain("Sam Nguyen");
    expect(document.body.textContent).not.toContain("Forty adults.");
  });
});

describe("the role is the skill's owner against the viewer, not which documents are listed", () => {
  it("shows nothing, and no owner-only part, when the viewer has no address", () => {
    auth.email = "";
    open([mine1, mine2, sarahs], { skillId: "s1" });
    expect(screen.queryByLabelText("Which documents")).toBeNull();
    expect(screen.queryByRole("button", { name: "Against the output example" })).toBeNull();
    expect(document.body.textContent).not.toContain("Forty adults.");
  });

  it("treats a viewer as a tester when the skill's owner is not known, so the creator's runs stay hidden", () => {
    open([mine1, mine2, sarahs], { ownerEmail: undefined });
    expect(document.body.textContent).not.toContain("Forty adults.");
  });

  it("gives a tester their older name-only run, never labelled as the creator's", () => {
    auth.email = "sarah.chen@example.invalid";
    auth.name = "Sarah Chen";
    const nameOnly = { ...sarahs, id: "t7", generated_by_email: undefined } as unknown as SkillIteration;
    const second = { ...sarahs, id: "t8", created_at: "2026-10-12" } as SkillIteration;
    open([mine1, nameOnly, second]);
    expect(within(screen.getByLabelText("Left document")).getAllByRole("option")).toHaveLength(2);
    expect(screen.getByLabelText("Left run context").textContent).toContain("run by Sarah Chen");
    expect(document.body.textContent).not.toContain("the creator");
  });

  it("keeps the owner the owner when a tester's runs are all that is listed", () => {
    open([sarahs, { ...sarahs, id: "t11", created_at: "2026-10-13" } as SkillIteration]);
    expect(within(screen.getByLabelText("Left document")).getAllByRole("option")).toHaveLength(2);
  });
});
