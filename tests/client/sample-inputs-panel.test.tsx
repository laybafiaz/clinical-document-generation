// @vitest-environment jsdom
// The test panel's questions (components/SampleTestPanel.tsx SampleInputs): the skill's inputs and its structuring
// questions, each answered for the run.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SampleInputs } from "@/components/SampleTestPanel";
import type { SkillTestRun } from "@/lib/client/backend";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// A synthetic test panel for an invented product: one input that decides a section, one structuring question.
const testRun = (over: Partial<SkillTestRun> = {}): SkillTestRun => ({
  agents: true,
  inputs: [
    {
      kind: "input",
      key: "study_phase",
      label: "Study phase",
      question: "Which study phase is this?",
      why: { fills: [{ id: "study-phase", heading: "Study phase" }], picksColumnOf: [], decides: [{ id: "efficacy", heading: "Efficacy", oneOf: ["Phase 3"] }] },
      answer: null,
      skipped: false,
    },
  ],
  structuring: [{ kind: "structuring", key: "Is this an amendment?", question: "Is this an amendment?", answer: null, skipped: false }],
  sections: [],
  changes: null,
  notes: null,
  ...over,
});

describe("SampleInputs", () => {
  it("asks the inputs and the structuring questions, and counts the answers of both", () => {
    render(<SampleInputs testRun={testRun()} answers={{ study_phase: "Phase 3" }} structuring={{}} onChange={() => undefined} onStructuringChange={() => undefined} />);
    expect(screen.getByLabelText("Which study phase is this?")).toBeTruthy();
    expect(screen.getByLabelText("Is this an amendment?")).toBeTruthy();
    expect(screen.getByText("Test inputs (1 of 2 answered)")).toBeTruthy();
  });

  it("answers each set apart: an input into the answers, a structuring question into the structuring answers", () => {
    const onChange = vi.fn();
    const onStructuringChange = vi.fn();
    render(<SampleInputs testRun={testRun()} answers={{}} structuring={{}} onChange={onChange} onStructuringChange={onStructuringChange} />);
    fireEvent.change(screen.getByLabelText("Which study phase is this?"), { target: { value: "Phase 2" } });
    fireEvent.change(screen.getByLabelText("Is this an amendment?"), { target: { value: "No" } });
    expect(onChange).toHaveBeenCalledWith({ study_phase: "Phase 2" });
    expect(onStructuringChange).toHaveBeenCalledWith({ "Is this an amendment?": "No" });
  });

  it("shows the questions when the skill asks only structuring questions, and nothing when it asks none", () => {
    const { container, rerender } = render(<SampleInputs testRun={testRun({ inputs: [] })} answers={{}} onChange={() => undefined} onStructuringChange={() => undefined} />);
    expect(screen.getByText("Test inputs (0 of 1 answered)")).toBeTruthy();
    rerender(<SampleInputs testRun={testRun({ inputs: [], structuring: [] })} answers={{}} onChange={() => undefined} />);
    expect(container.textContent).toBe("");
  });
});
