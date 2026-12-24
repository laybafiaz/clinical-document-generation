import { describe, expect, it } from "vitest";
import { diffSkills, parseSkill } from "@/lib/skill";
import { sectionPlans } from "@/server/agents/request";
import { composeMarkdown } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";

// Where a section's kind is read from, and so which edit can change the next request. The canvas Skill tab edits
// and saves the canvas copy of skill.md (lib/store.ts) and diffs it with lib/skill.ts diffSkills; the agents'
// request reads each section's kind from the stored skill record's structured metadata
// (server/agents/request.ts sectionPlans, server/skills/workspace.ts sectionMetadataByAnchor), never from the
// JSON block skill.md renders under a section.

const record = (metadata: Record<string, unknown>, skillMarkdown = "") =>
  SkillRecord.parse({
    id: "skill-xy-1234-cpp",
    name: "XY-1234 CPP",
    status: "published",
    version: "1.0",
    document_type: "CPP",
    description: "Writes the XY-1234 certificate of pharmaceutical product.",
    sections: [{ name: "Urgent", content: "**Expectation:** Whether review is urgent.", metadata }],
    skill_markdown: skillMarkdown,
  });

const FIXED = { kind: "fixed", fixed_value: "No" };
const INPUT = { kind: "input", input_key: "urgent" };

describe("a change to a section's metadata", () => {
  it("is not a section change in the canvas copy of skill.md", () => {
    const before = composeMarkdown(record(FIXED));
    const after = composeMarkdown(record(INPUT));
    expect(after).not.toBe(before);
    expect(diffSkills(parseSkill(before), parseSkill(after))).toEqual([]);
  });

  it("reaches the request only through the stored record, whatever skill.md's JSON block says", () => {
    // skill.md written while the section was an input section; the record now holds it as fixed.
    const written = composeMarkdown(record(INPUT));
    const [plan] = sectionPlans(record(FIXED, written), []);
    expect(plan).toMatchObject({ id: "urgent", kind: "fixed", fixedValue: "No" });
    expect(plan).not.toHaveProperty("inputKey");

    // The canvas edit leaves the record as it was, so the next request is the same.
    const edited = written.replace('"kind": "input"', '"kind": "evidence"');
    expect(edited).not.toBe(written);
    expect(sectionPlans(record(FIXED, edited), [])).toEqual([plan]);
  });
});
