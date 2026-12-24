import { describe, expect, it } from "vitest";
import { isUntitled, missingRequired, nameTaken, parseSkillType, requireCompleteDefinition, requireSkillName, requireUniqueName } from "@/server/skills/validate";
import { SkillRecord } from "@/shared/api/skills";

const records = [SkillRecord.parse({ id: "dose-table-review", name: "Dose Table Review" }), SkillRecord.parse({ id: "other", name: "Other" })];
const thrown = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    const e = error as { status: number; code: string; message: string; details?: unknown };
    return { status: e.status, code: e.code, message: e.message, details: e.details };
  }
  return null;
};

describe("skill validation", () => {
  it("knows an untitled skill and the required fields", () => {
    expect(["", "Untitled skill", "untitled-skill", "Untitled Skill 3", "Dose"].map(isUntitled)).toEqual([true, true, true, true, false]);
    expect(missingRequired({ name: "Untitled skill 2", description: " ", instructions: "x" })).toEqual(["name", "description"]);
  });
  it("maps skill type labels and refuses unknown ones", () => {
    expect(parseSkillType("", "")).toEqual({ skillType: "orchestration", kind: "Orchestrator" });
    expect(parseSkillType("Sub Skill")).toEqual({ skillType: "sub", kind: "Section" });
    expect(parseSkillType("", "section")).toEqual({ skillType: "sub", kind: "Section" });
    expect(thrown(() => parseSkillType("macro"))).toMatchObject({ status: 422, code: "invalid_skill_type", message: "Skill type must be orchestration or sub.", details: [{ path: "skill_type" }] });
  });
  it("requires a trimmed name of at most 120 characters, unique ignoring case", () => {
    expect(requireSkillName("  Dose  ")).toBe("Dose");
    expect(thrown(() => requireSkillName("  "))).toMatchObject({ status: 422, code: "invalid_name", message: "Name is required.", details: [{ path: "name" }] });
    expect(thrown(() => requireSkillName("x".repeat(121)))).toMatchObject({ message: "Name must be 120 characters or fewer." });
    expect(nameTaken(records, " dose table REVIEW ")?.id).toBe("dose-table-review");
    expect(nameTaken(records, "dose table review", "dose-table-review")).toBeUndefined();
    expect(thrown(() => requireUniqueName(records, "Other"))).toMatchObject({ status: 409, code: "duplicate_name", message: "A skill named Other already exists.", details: [{ path: "name", existing_id: "other", existing_name: "Other" }] });
  });
  it("asks for a name and a purpose before saving or sending for review", () => {
    expect(thrown(() => requireCompleteDefinition(records, { id: "x", name: "Untitled skill", description: "", skill_type: "orchestration" }))).toMatchObject({ status: 422, code: "incomplete", message: "Add a name and a purpose before saving.", details: [{ path: "name", missing_fields: ["name", "description"] }] });
    expect(thrown(() => requireCompleteDefinition(records, { id: "x", name: "Named", description: "", skill_type: "sub" }, "sending it for review"))).toMatchObject({ message: "Add a purpose before sending it for review." });
    expect(thrown(() => requireCompleteDefinition(records, { id: "x", name: "Named", description: "P", skill_type: "weird" }))).toMatchObject({ code: "invalid_skill_type" });
    expect(thrown(() => requireCompleteDefinition(records, { id: "x", name: "Other", description: "P", skill_type: "sub" }))).toMatchObject({ code: "duplicate_name" });
    expect(requireCompleteDefinition(records, { id: "other", name: "Other", description: "P", skill_type: "sub" })).toBeUndefined();
  });
});
