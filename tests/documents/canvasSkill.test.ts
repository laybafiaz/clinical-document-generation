import { describe, expect, it } from "vitest";
import { canvasSkillFromRecord } from "@/server/documents/canvasSkill";
import type { SkillRecord } from "@/shared/api/skills";

function record(over: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: "dose-review",
    name: "Dose Review",
    kind: "Orchestrator",
    document_type: "",
    description: "A dosing note",
    owner: "maya.patel@example.com",
    status: "published",
    version: "1.0",
    eval_passed: false,
    eval_note: "",
    approved_by: "",
    part_of: "",
    suite_allowed: null,
    suite_note: "",
    suite_ran_at: "",
    sections: [],
    department: "",
    instructions: "State the dose and the source.",
    guardrails: "",
    criteria: "",
    skill_type: "orchestration",
    model: "",
    restrict_sources: false,
    files: [],
    iterations: [],
    testers: [],
    comments: [],
    publication_document: "",
    returned_by: "",
    verbatim_text: "",
    skill_markdown: "",
    missing_fields: [],
    conversation_summary: "",
    name_conflict: "",
    duplicate_of: "",
    do_not_use: "",
    trigger_phrases: [],
    create_step: 1,
    template_tables: [],
    structuring_questions: [],
    audit_trail: [],
    import_provenance: null,
    ...over,
  };
}

describe("canvasSkillFromRecord", () => {
  it("turns stored sections into canvas sections that can be drafted", () => {
    const skill = canvasSkillFromRecord(
      record({
        sections: [
          { name: "Background", content: "Describe the study." },
          { name: "Background", content: "The second background." },
        ],
      }),
    );
    expect(skill.id).toBe("dose-review");
    expect(skill.sections.map((section) => section.id)).toEqual(["background", "background-2"]);
    expect(skill.sections[0]?.sources).toEqual(["protocol"]);
    expect(skill.sections[0]?.expectation).toBe("Describe the study.");
  });

  it("uses the skill instructions when the skill has no sections", () => {
    const skill = canvasSkillFromRecord(record());
    expect(skill.sections).toHaveLength(1);
    expect(skill.sections[0]?.expectation).toBe("State the dose and the source.");
  });

  it("prefers markdown headings when the skill file has them", () => {
    const skill = canvasSkillFromRecord(
      record({
        skill_markdown: "## Findings {#findings}\n**Expectation:** List the findings.\n**Sources:** csr\n",
      }),
    );
    expect(skill.sections.map((section) => section.id)).toEqual(["findings"]);
    expect(skill.sections[0]?.sources).toEqual(["csr"]);
  });
});
