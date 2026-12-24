// @vitest-environment jsdom
// Running the skill from the Builder chat: the run card and the result card (components/SkillRunCard.tsx).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPayload, SkillRunCard, SkillRunResultCard, startingRunAnswers } from "@/components/SkillRunCard";
import { backend, type SkillDetail, type SkillPreRun, type SkillPreRunQuestion, type SkillRunResult, type SkillSessionRunSetup } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Synthetic: an invented skill for study QZ-4471.
const AUDIENCE = "Who reads this brief?";
const setup = (over: Partial<SkillSessionRunSetup> = {}): SkillSessionRunSetup => ({
  session_id: "sks-1",
  skill_id: "s1",
  can_run: true,
  reason: "",
  agents: true,
  input_files: [
    { name: "Visit notes.md", kind: "reference" },
    { name: "Site log.md", kind: "reference" },
  ],
  input_keys: ["study_phase", "site_number"],
  answers: { site_number: "S-014" },
  structuring: { [AUDIENCE]: "The study team" },
  notice: "",
  last: null,
  ...over,
});

const question = (over: Partial<SkillPreRunQuestion>): SkillPreRunQuestion => ({
  id: "q1",
  kind: "text",
  question: "",
  options: [],
  suggestion: "",
  source: "",
  input_key: "",
  why: [],
  ...over,
});

// The test document's own pre-run step: one declared input with the branch it decides, one structuring question,
// and one question the skill's text asks, answered from the input documents.
const preRun = (): SkillPreRun => ({
  questions: [
    question({ id: "input:study_phase", kind: "choice", question: "Which study phase is this?", options: ["Phase 3"], input_key: "study_phase", why: ["Decides 3. Efficacy (Phase 3)."] }),
    question({ id: "structuring:1", question: AUDIENCE, why: ["Shapes the document's structure."] }),
    question({ id: "q1", question: "Which monitor wrote the visit?", suggestion: "R. Okafor", source: "document 1, page 1" }),
  ],
  templates: [],
  note: "",
});

const result = (over: Partial<SkillRunResult> = {}): SkillRunResult => ({
  iteration_id: "it-2",
  document_number: 2,
  engine: "agents",
  sections: [
    { id: "study-phase", name: "1. Study phase", status: "FILLED_CITED", reason: null, reason_text: null, citations: 0 },
    { id: "findings", name: "2. Findings", status: "NEEDS_AUTHOR", reason: "no_source", reason_text: "None of this document's sources covers this section.", citations: 0 },
    { id: "efficacy", name: "3. Efficacy", status: "NOT_APPLICABLE", reason: null, reason_text: null, citations: 0 },
  ],
  counts: { FILLED_CITED: 1, NEEDS_AUTHOR: 1, NEEDS_VALIDATION: 0, NOT_APPLICABLE: 1, NOT_GENERATED: 0 },
  decisions: [
    {
      number: 1,
      section_id: "findings",
      heading: "2. Findings",
      reason: "no_source",
      reason_text: "None of this document's sources covers this section.",
      input_key: null,
      options: [
        { id: "add_source", label: "Add a source", effect: "" },
        { id: "retry", label: "Retry", effect: "" },
      ],
      default: "write_myself",
    },
  ],
  input_notes: {},
  input_notice: "",
  stop: null,
  dropped_files: [],
  ...over,
});

const skill = (): SkillDetail =>
  ({
    id: "s1",
    name: "QZ-4471 Visit Report",
    files: [],
    comments: [],
    iterations: [
      { id: "it-1", output: "# One", created_at: "" },
      { id: "it-2", output: "# Two", created_at: "", engine: "agents", units: [{ sectionId: "findings" }], answers: { study_phase: "Phase 3" }, structuring_answers: { [AUDIENCE]: "The study team" }, test_inputs: "" },
    ],
  }) as unknown as SkillDetail;

describe("the run card", () => {
  it("asks what the test document's pre-run step asks, starts from the owner's last answers, and runs on the documents ticked", async () => {
    vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup());
    const questions = vi.spyOn(backend, "skillTestRunQuestions").mockResolvedValue(preRun());
    const onRun = vi.fn().mockResolvedValue(undefined);
    render(<SkillRunCard sessionId="sks-1" skillId="s1" busy={false} onRun={onRun} onCancel={() => {}} />);
    expect(await screen.findByText("Which study phase is this?")).toBeTruthy();
    expect(questions).toHaveBeenCalledWith("s1");
    expect(screen.getByText("Decides 3. Efficacy (Phase 3).")).toBeTruthy();
    // The structuring question starts from the owner's last answer; the text's question from the documents.
    expect((screen.getByLabelText(AUDIENCE) as HTMLTextAreaElement).value).toBe("The study team");
    expect(screen.getByText(/Found in document 1, page 1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Phase 3" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Read Site log.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() =>
      expect(onRun).toHaveBeenCalledWith({
        answers: { site_number: "S-014", study_phase: "Phase 3" },
        structuring: { [AUDIENCE]: "The study team" },
        test_inputs: "The author's answers to the skill's questions:\n- Which monitor wrote the visit? R. Okafor",
        input_files: ["Visit notes.md"],
      }),
    );
  });

  it("holds the run with the server's reason, with no input document chosen, and while busy", async () => {
    vi.spyOn(backend, "skillTestRunQuestions").mockResolvedValue(preRun());
    vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup({ can_run: false, reason: "A test run needs at least one input document to draft from.", input_files: [] }));
    const { unmount } = render(<SkillRunCard sessionId="sks-1" skillId="s1" busy={false} onRun={vi.fn()} onCancel={() => {}} />);
    expect(await screen.findByText("A test run needs at least one input document to draft from.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup());
    const { rerender } = render(<SkillRunCard sessionId="sks-1" skillId="s1" busy={false} onRun={vi.fn()} onCancel={() => {}} />);
    await screen.findByText("Which study phase is this?");
    fireEvent.click(screen.getByRole("checkbox", { name: "Read Visit notes.md" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Read Site log.md" }));
    expect(screen.getByText("Choose at least one input document.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SkillRunCard sessionId="sks-1" skillId="s1" busy onRun={vi.fn()} onCancel={() => {}} />);
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("accepts a held template mapping from the card, then lets the run start", async () => {
    const reason = "Before a test run the skill needs this settled (sections). Do the sections map to the template like this? 3 of 3 sections match a heading of Template.docx; template headings with no section: 4. Study Design. Accept the mapping, or tell me the sections or headings left unmapped are intentional.";
    vi.spyOn(backend, "skillTestRunQuestions").mockResolvedValue({ questions: [], templates: [], note: "" });
    const load = vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup({ can_run: false, reason, agents: false, input_files: [{ name: "Protocol.pdf", kind: "reference" }] }));
    const decide = vi.spyOn(backend, "recordIntakeDecision").mockResolvedValue({} as never);
    const onSettled = vi.fn();
    render(<SkillRunCard sessionId="sks-1" skillId="s1" busy={false} onRun={vi.fn()} onCancel={() => {}} onSettled={onSettled} />);
    expect(await screen.findByRole("button", { name: "Accept mapping" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    load.mockResolvedValue(setup({ can_run: true, agents: false, input_files: [{ name: "Protocol.pdf", kind: "reference" }] }));
    fireEvent.click(screen.getByRole("button", { name: "Accept mapping" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("s1", "outline", "confirmed"));
    await waitFor(() => expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(false));
    expect(onSettled).toHaveBeenCalled();
  });

  it("without the document agents sends every answer in the test case and no choice of documents", () => {
    const questions = preRun().questions;
    const answers = { ...startingRunAnswers(questions, setup()), "input:study_phase": "Phase 3" };
    const all = new Set(["Visit notes.md", "Site log.md"]);
    expect(runPayload(setup({ agents: false }), questions, answers, all)).toEqual({
      answers: {},
      structuring: {},
      test_inputs: `The author's answers to the skill's questions:\n- Which study phase is this? Phase 3\n- ${AUDIENCE} The study team\n- Which monitor wrote the visit? R. Okafor`,
    });
  });
});

describe("the result card", () => {
  it("lists each section with its status and citations, and the decisions left as a checklist", () => {
    render(<SkillRunResultCard sessionId="sks-1" skill={skill()} result={result()} busy={false} onOpen={() => {}} onRegenerate={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Document 2" })).toBeTruthy();
    const rows = Array.from(document.querySelectorAll("[data-section-id]")).map((row) => row.getAttribute("data-section-id"));
    expect(rows).toEqual(["study-phase", "findings", "efficacy"]);
    expect(screen.getByText("Needs an author")).toBeTruthy();
    expect(screen.getByText("Not applicable")).toBeTruthy();
    expect(screen.getByText("Decisions left for you (1 open)")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: 2. Findings" }));
    expect(screen.getByText("Decisions left for you (0 open)")).toBeTruthy();
    expect(screen.getByText("Options: Add a source, Retry.")).toBeTruthy();
  });

  it("shows the transcript's summary after a reload, and opens the document", () => {
    const onOpen = vi.fn();
    render(
      <SkillRunResultCard
        sessionId="sks-1"
        skill={skill()}
        summary={{ iteration_id: "it-2", counts: { FILLED_CITED: 2, NEEDS_AUTHOR: 1 }, open_decisions: [{ section_id: "findings", heading: "2. Findings", reason: "no_source" }] }}
        busy={false}
        onOpen={onOpen}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.getByText("2 filled, cited · 1 needs an author")).toBeTruthy();
    expect(screen.getByText("2. Findings")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open document" }));
    expect(onOpen).toHaveBeenCalledWith("it-2");
    expect(screen.getByRole("button", { name: "Download Word" })).toBeTruthy();
  });

  it("regenerates only the sections changed since this document, with its answers", async () => {
    vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup({ last: { iteration_id: "it-2", changed: ["findings"], skill_wide: [] } }));
    const onRegenerate = vi.fn().mockResolvedValue(undefined);
    render(<SkillRunResultCard sessionId="sks-1" skill={skill()} result={result()} busy={false} onOpen={() => {}} onRegenerate={onRegenerate} />);
    fireEvent.click(screen.getByRole("button", { name: "Regenerate changed" }));
    await waitFor(() =>
      expect(onRegenerate).toHaveBeenCalledWith({ answers: { study_phase: "Phase 3" }, section_ids: ["findings"], base_iteration: "it-2", test_inputs: "", structuring: { [AUDIENCE]: "The study team" } }),
    );
  });

  it("says so when nothing changed, and keeps Regenerate changed off while busy", async () => {
    vi.spyOn(backend, "skillSessionRunSetup").mockResolvedValue(setup({ last: { iteration_id: "it-2", changed: [], skill_wide: [] } }));
    const info = vi.spyOn(toast, "info").mockImplementation(() => undefined);
    const onRegenerate = vi.fn();
    const { rerender } = render(<SkillRunResultCard sessionId="sks-1" skill={skill()} result={result()} busy={false} onOpen={() => {}} onRegenerate={onRegenerate} />);
    fireEvent.click(screen.getByRole("button", { name: "Regenerate changed" }));
    await waitFor(() => expect(info).toHaveBeenCalledWith("No section changed since this document."));
    expect(onRegenerate).not.toHaveBeenCalled();
    rerender(<SkillRunResultCard sessionId="sks-1" skill={skill()} result={result()} busy onOpen={() => {}} onRegenerate={onRegenerate} />);
    expect((screen.getByRole("button", { name: "Regenerate changed" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
