import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps } from "@/server/deps";
import { addFile } from "@/server/skills/files";
import { downloadSkillFile } from "@/server/skills/service";
import type { User } from "@/server/users/store";
import { testConfig } from "../support/env";
import { canViewSkill, requireOwner, requireVisible, summary, toDetail } from "@/server/skills/access";
import { SkillRecord } from "@/shared/api/skills";

const maya = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator" };
const sarah = { email: "sarah.chen@example.com", name: "Sarah Chen", persona: "document-creator" };
const jordan = { email: "jordan.lee@example.com", name: "Jordan Lee", persona: "business-admin" };
const alex = { email: "alex.rivera@example.com", name: "Alex Rivera", persona: "administrator" };
// Same personas as maya/sarah, but neither this skill's owner nor one of its
// assigned testers: proves visibility here comes from the task assignment
// (DF-90's "complete MVP Review" example), not from holding the persona.
const noah = { email: "noah.kim@example.com", name: "Noah Kim", persona: "skills-creator" };
const priya = { email: "priya.iyer@example.com", name: "Priya Iyer", persona: "document-creator" };
const skill = SkillRecord.parse({
  id: "dose-table-review", name: "Dose Table Review", owner: "Maya.Patel@example.com", status: "mvp-review", publication_document: "it2",
  testers: [{ email: "SARAH.CHEN@example.com", name: "Sarah Chen" }],
  files: [
    { id: "f1", name: "uspi.pdf", kind: "reference", stage: "creation" },
    { id: "f2", name: "sarah-input.md", kind: "test-input", stage: "testing", uploaded_by: "sarah.chen@example.com" },
    { id: "f3", name: "sam-input.md", kind: "test-input", stage: "testing", uploaded_by: "sam.nguyen@example.com" },
    { id: "f4", name: "result.md", kind: "test-result", stage: "testing", uploaded_by: "sam.nguyen@example.com" },
  ],
  iterations: [{ id: "it1", output: "one", input_files: ["uspi.pdf", "sarah-input.md"] }, { id: "it2", output: "two", input_files: [] }],
  skill_markdown: "---\nid: x\n---\n## Purpose\n\nP\n\n## Documents\n\n- uspi.pdf\n",
});
const messages = [{ role: "user", text: "hi", created_at: "Today 10:00" }];

describe("visibility", () => {
  it("lets owners, testers, business administrators and (for published skills) skill-page personas view a skill", () => {
    expect(canViewSkill(skill, maya)).toBe(true);
    expect(canViewSkill(skill, sarah)).toBe(true);
    expect(canViewSkill(skill, jordan)).toBe(true);
    expect(canViewSkill(skill, alex)).toBe(false);
    expect(canViewSkill({ ...skill, status: "published", testers: [] }, sarah)).toBe(true);
    expect(canViewSkill({ ...skill, status: "published", testers: [] }, alex)).toBe(false);
    expect(() => requireVisible(skill, alex)).toThrow("Not allowed to view this skill.");
    expect(() => requireOwner(skill, sarah)).toThrow("Only the skill owner can change this skill.");
    expect(() => requireOwner({ ...skill, owner: jordan.email }, jordan)).toThrow(/owner/); // business-admin lacks skill.create
    expect(requireOwner(skill, maya)).toBeUndefined();
  });

  // DF-90: visibility here comes from being the owner or an assigned
  // tester (a task assignment), not from holding a given persona - a second
  // Skill Creator or Document Author with neither gets nothing extra over
  // what their base persona already allows (the published library only).
  it("gives no draft/review visibility to someone who merely shares a persona with the owner or a tester", () => {
    expect(canViewSkill(skill, noah)).toBe(false);
    expect(canViewSkill(skill, priya)).toBe(false);
    expect(canViewSkill({ ...skill, status: "published", testers: [] }, noah)).toBe(true);
    expect(canViewSkill({ ...skill, status: "published", testers: [] }, priya)).toBe(true);
  });
});

describe("detail views", () => {
  it("gives the owner everything, with the rendered markdown and derived fields", () => {
    const detail = toDetail(skill, messages, "sks-1", maya);
    expect(detail.messages).toEqual(messages);
    expect(detail.session_id).toBe("sks-1");
    expect(detail.skill_markdown).toContain("id: dose-table-review");
    expect(detail.artifact_name).toMatch(/^DoseTableReview_v01_\d{8}\.md$/);
    expect(Array.isArray(detail.intake_missing)).toBe(true);
    expect(toDetail({ ...skill, skill_markdown: "" }, [], "", maya).skill_markdown).toBe("");
    expect(toDetail(skill, messages, "sks-1").files).toHaveLength(4); // no viewer: unfiltered
  });
  it("names the creator's latest test-document model as the one testers run on", () => {
    const runs = {
      ...skill,
      iterations: [
        { ...skill.iterations[0], model: "gemini-2.5-pro" },
        { ...skill.iterations[1], model: "gemini-3.8-flash", generated_by: "Sarah Chen", generated_by_email: "sarah.chen@example.com" },
      ],
    };
    expect(toDetail(runs, [], "", maya).tester_model).toBe("gemini-2.5-pro");
    expect(toDetail(runs, [], "", sarah).tester_model).toBe("gemini-2.5-pro");
    expect(toDetail(skill, [], "", maya).tester_model).toBe("");
  });
  it("shows a tester only test material, their own inputs, no chat and no document list", () => {
    const detail = toDetail(skill, messages, "sks-1", sarah);
    expect(detail.files.map((f) => f.id)).toEqual(["f2", "f4"]);
    expect(detail.iterations).toEqual([]);
    const own = toDetail(SkillRecord.parse({ ...skill, iterations: [{ ...skill.iterations[0], generated_by: "Sarah Chen", generated_by_email: "sarah.chen@example.com" }] }), messages, "sks-1", sarah);
    expect(own.iterations[0].input_files).toEqual(["sarah-input.md"]);
    expect(detail.messages).toEqual([]);
    expect(detail.session_id).toBe("");
    expect(detail.skill_markdown).not.toContain("## Documents");
    expect(detail.skill_markdown).toContain("## Purpose");
  });
  it("shows a reviewing business administrator only the attached test document's text", () => {
    const detail = toDetail(skill, messages, "sks-1", jordan);
    expect(detail.iterations.map((i) => i.output)).toEqual(["", "two"]);
    expect(detail.files).toHaveLength(4);
    expect(detail.messages).toEqual(messages);
  });
  it("summarises for the list", () => {
    expect(summary({ ...skill, suite_allowed: false })).toEqual({ id: "dose-table-review", name: "Dose Table Review", meta: "Orchestrator · Maya.Patel@example.com", status: "mvp-review", blocked: true, testing_passed: false, returned_by: "", skill_type: "orchestration" });
    expect(summary({ ...skill, skill_type: "sub", kind: "Section" }).skill_type).toBe("sub");
  });
});

describe("tester visibility on this skill", () => {
  const published = SkillRecord.parse({ ...skill, status: "published", testers: [] });
  const adminTester = SkillRecord.parse({ ...skill, testers: [{ email: "jordan.lee@example.com", name: "Jordan Lee" }] });
  it("gives a business administrator who is the assigned tester the tester view", () => {
    const detail = toDetail(adminTester, messages, "sks-1", jordan);
    expect(detail.files.map((f) => f.id)).toEqual(["f4"]);
    expect(detail.messages).toEqual([]);
    expect(detail.session_id).toBe("");
    expect(detail.skill_markdown).not.toContain("## Documents");
  });
  it("keeps the full view for the owner, even one who is also a tester", () => {
    const both = SkillRecord.parse({ ...skill, testers: [{ email: "maya.patel@example.com", name: "Maya Patel" }] });
    for (const s of [skill, both]) {
      const detail = toDetail(s, messages, "sks-1", maya);
      expect(detail.files).toHaveLength(4);
      expect(detail.messages).toEqual(messages);
      expect(detail.session_id).toBe("sks-1");
    }
  });
  it("gives another document creator on a published skill the minimal detail", () => {
    const detail = toDetail(published, messages, "sks-1", priya);
    expect(detail.files).toEqual([]);
    expect(detail.messages).toEqual([]);
    expect(detail.session_id).toBe("");
    expect(detail.iterations.every((i) => i.input_files.length === 0)).toBe(true);
    expect(detail.skill_markdown).toContain("## Purpose");
    expect(detail.skill_markdown).not.toContain("uspi.pdf");
  });
  it("recognises the tester whatever the case of the signed-in email", () => {
    const detail = toDetail(skill, messages, "sks-1", { ...sarah, email: "Sarah.Chen@example.com" });
    expect(detail.files.map((f) => f.id)).toEqual(["f2", "f4"]);
    expect(detail.messages).toEqual([]);
    expect(detail.session_id).toBe("");
  });
  it("gives a tester none of the creator's test documents, a business administrator assigned as tester included", () => {
    const owned = SkillRecord.parse({ ...skill, iterations: [{ ...skill.iterations[0], generated_by: "", input_files: ["uspi.pdf", "creator-case.md"] }, skill.iterations[1]] });
    expect(toDetail(owned, messages, "sks-1", sarah).iterations).toEqual([]);
    expect(toDetail({ ...owned, testers: adminTester.testers }, messages, "sks-1", jordan).iterations).toEqual([]);
    expect(toDetail(owned, messages, "sks-1", maya).iterations.map((i) => i.output)).toEqual(["one", "two"]);
  });
  it("refuses a tester a creator file download, and allows their own and the owner's", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    let rec = SkillRecord.parse({ id: "dl1", name: "DL", owner: maya.email, status: "mvp-review", testers: [{ email: "SARAH.CHEN@example.com", name: "Sarah Chen" }, { email: "jordan.lee@example.com", name: "Jordan Lee" }] });
    const bytes = new TextEncoder().encode("x");
    rec = await addFile(deps, rec, { filename: "creator.md", data: bytes, kind: "reference", stage: "creation", uploadedBy: maya.email, onConflict: "cancel" });
    rec = await addFile(deps, rec, { filename: "mine.md", data: bytes, kind: "test-input", stage: "testing", uploadedBy: sarah.email, onConflict: "cancel" });
    await deps.skills.append(rec, [], { writeKind: "manual_save", createdBy: maya.email });
    const [creator, mine] = rec.files;
    const as = (v: typeof maya) => v as unknown as User;
    await expect(downloadSkillFile(deps, as(sarah), "dl1", creator.id)).rejects.toMatchObject({ status: 404 });
    await expect(downloadSkillFile(deps, as(jordan), "dl1", creator.id)).rejects.toMatchObject({ status: 404 });
    await expect(downloadSkillFile(deps, as(priya), "dl1", creator.id)).rejects.toMatchObject({ status: 403 });
    expect((await downloadSkillFile(deps, as(sarah), "dl1", mine.id)).name).toBe("mine.md");
    expect((await downloadSkillFile(deps, as(maya), "dl1", creator.id)).name).toBe("creator.md");
    await deps.skills.append({ ...rec, status: "published", testers: [] }, [], { writeKind: "manual_save", createdBy: maya.email });
    await expect(downloadSkillFile(deps, as(priya), "dl1", creator.id)).rejects.toMatchObject({ status: 403 });
  });
});
