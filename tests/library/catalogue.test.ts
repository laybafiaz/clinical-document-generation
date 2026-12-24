import { describe, expect, it } from "vitest";
import { libraryEntries, libraryEntry } from "@/server/library/catalogue";
import { SkillRecord } from "@/shared/api/skills";

const skill = (id: string, over: Record<string, unknown>) => SkillRecord.parse({ id, name: id, owner: "maya.patel@example.com", ...over });
const records = [
  skill("srd", { name: "SRD New Document", status: "published", description: "Master orchestration", document_type: "Scientific Response Document", kind: "Orchestrator", version: "1.0", approved_by: "Jordan Lee", sections: [{ name: "A" }, { name: "B" }] }),
  skill("alpha", { name: "alpha dose", status: "published", document_type: "", kind: "Section", department: "Medical", skill_type: "sub" }),
  skill("draft", { name: "Draft only", status: "draft", description: "orchestration" }),
];

describe("the catalogue", () => {
  it("carries the choosing fields, not the working material", () => {
    expect(libraryEntry(records[0])).toEqual({ id: "srd", name: "SRD New Document", description: "Master orchestration", document_type: "Scientific Response Document", skill_type: "orchestration", department: "", version: "1.0", owner: "maya.patel@example.com", approved_by: "Jordan Lee", section_count: 2 });
    expect(libraryEntry(records[1]).document_type).toBe("Section"); // falls back to the kind
  });
  it("lists only published skills, filtered case-insensitively over name, description and type, ordered by name", () => {
    expect(libraryEntries(records, "").map((e) => e.id)).toEqual(["alpha", "srd"]);
    expect(libraryEntries(records, "ORCHESTRATION").map((e) => e.id)).toEqual(["srd"]);
    expect(libraryEntries(records, "dose").map((e) => e.id)).toEqual(["alpha"]);
    expect(libraryEntries(records, "nothing")).toEqual([]);
  });
});
