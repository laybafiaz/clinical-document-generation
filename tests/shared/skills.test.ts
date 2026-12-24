import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SkillDetail, SkillRecord, SkillUpdateRequest } from "@/shared/api/skills";

const raw = JSON.parse(readFileSync(new URL("../fixtures/skill-raw.json", import.meta.url), "utf8")) as Record<string, unknown>;

describe("SkillRecord", () => {
  it("parses a row written by the previous backend and keeps keys it does not know", () => {
    const record = SkillRecord.parse(raw);
    expect(record.id).toBe("dose-table-review");
    expect(record.testers[0]).toEqual({ email: "sarah.chen@example.com", name: "Sarah Chen", status: "assigned", verdict: "" });
    expect(record.sections[0]).toMatchObject({ id: "s1", name: "Dose table" }); // the unknown section key survives
    expect((record as Record<string, unknown>).legacy_flag).toBe(true);
    expect(JSON.parse(JSON.stringify(record)).legacy_flag).toBe(true);
  });
  it("fills every field the dataclass defaults, and accepts null where older rows wrote it", () => {
    const record = SkillRecord.parse({ id: "x", name: "X", department: null, files: null, suite_allowed: null, version: 1 });
    expect(record).toMatchObject({ kind: "Orchestrator", status: "draft", version: "1", department: "", files: [], suite_allowed: null, create_step: 1, import_provenance: null, trigger_phrases: [] });
  });
  it("refuses a record with no id", () => {
    expect(SkillRecord.safeParse({ name: "no id" }).success).toBe(false);
  });
  it("can be rendered as JSON Schema for the API description", () => {
    const schema = z.toJSONSchema(SkillDetail) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["id", "name", "testers", "messages", "session_id", "artifact_name", "intake_missing"]));
  });
});

describe("SkillDetail and requests", () => {
  it("adds the four response-only fields with defaults", () => {
    const detail = SkillDetail.parse(raw);
    expect(detail).toMatchObject({ messages: [], session_id: "", artifact_name: "", intake_missing: [] });
  });
  it("treats every update field as optional and strips nothing the previous API accepted", () => {
    expect(SkillUpdateRequest.parse({})).toEqual({});
    expect(SkillUpdateRequest.parse({ name: "A", sections: [{ name: "S" }], restrict_sources: true })).toEqual({ name: "A", sections: [{ name: "S", content: "" }], restrict_sources: true });
    expect(SkillUpdateRequest.safeParse({ create_step: "3" }).success).toBe(false);
  });
});
