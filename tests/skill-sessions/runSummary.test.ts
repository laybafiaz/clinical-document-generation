import { describe, expect, it } from "vitest";
import { runMessageText } from "@/server/skill-sessions/runSummary";
import type { SkillRunResult } from "@/shared/api/sessions";

// The transcript's line for a run from the chat (skill-sessions/runSummary.ts). Synthetic.
const result = (over: Partial<SkillRunResult> = {}): SkillRunResult => ({
  iteration_id: "it-1",
  document_number: 1,
  engine: "agents",
  sections: [],
  counts: { FILLED_CITED: 2, NEEDS_AUTHOR: 0, NEEDS_VALIDATION: 0, NOT_APPLICABLE: 0, NOT_GENERATED: 1 },
  decisions: [],
  input_notes: {},
  input_notice: "",
  stop: null,
  dropped_files: [],
  ...over,
});

describe("runMessageText", () => {
  it("names a stop by its code in one fixed sentence, never by the run's own message", () => {
    const text = runMessageText(result({ stop: { code: "sample_timeout", message: "Free text that must not reach the transcript." } }));
    expect(text).toBe("Document 1 is ready. Sections: 2 filled, cited; 1 not generated. The run stopped before every section was written (sample_timeout). No decision is left for you.");
  });

  it("names the inherited input documents the skill no longer has", () => {
    expect(runMessageText(result({ dropped_files: ["site-notes.md", "lab.md"] }))).toContain("Left out, since the skill no longer has them: site-notes.md, lab.md.");
  });
});
