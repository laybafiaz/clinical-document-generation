import { describe, expect, it } from "vitest";
import type { Notification } from "@/server/notifications/store";
import { hrefFor, present, progressFor, toneFor } from "@/server/notifications/present";
import type { User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";

const n = (over: Partial<Notification>): Notification => ({ id: "x", recipientEmail: "sarah.chen@example.com", skillId: "s1", skillName: "S1", title: "Testing requested", body: "b", createdAt: new Date(1), readAt: null, ...over });
const skill = (over: Record<string, unknown>) => SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com", ...over });
const lookups = (s?: SkillRecord, u?: User) => ({ skill: () => s, user: () => u });

describe("presenting notices", () => {
  it("rewrites outcome notices saved by earlier builds into today's wording", () => {
    expect(present(n({ title: "Verdict recorded", body: "Sarah Chen recorded a verdict on S1: “Passed: fine”" }))).toEqual(["Passed", "Sarah Chen sent feedback on S1: “fine”"]);
    expect(present(n({ title: "Revisions requested", body: "Sarah Chen asked for revisions to S1. “units”" }))).toEqual(["Needs revisions", "Sarah Chen sent feedback on S1: “units”"]);
    expect(present(n({ title: "SME passed", body: "Sarah Chen passed S1." }))).toEqual(["Passed", "Sarah Chen sent feedback on S1."]);
    expect(present(n({ title: "New feedback", body: "kept" }))).toEqual(["New feedback", "kept"]);
    expect(toneFor(n({ title: "Skill rejected" }))).toBe("danger");
    expect(toneFor(n({ title: "Unknown title" }))).toBe("info");
  });
  it("marks a testing request done once the tester submitted, and a publication request once decided", () => {
    const assigned = skill({ status: "mvp-review", testers: [{ email: "sarah.chen@example.com", status: "assigned" }] });
    expect(progressFor(n({}), lookups(assigned))).toEqual({ done: false, stage: "MVP Test" });
    const submitted = skill({ status: "mvp-review", testers: [{ email: "SARAH.CHEN@example.com", status: "complete", verdict: "Passed" }] });
    expect(progressFor(n({}), lookups(submitted))).toEqual({ done: true, stage: "Test submitted" });
    expect(progressFor(n({}), lookups(skill({ status: "published" })))).toEqual({ done: true, stage: "Approved" });
    expect(progressFor(n({ title: "Ready for publication" }), lookups(skill({ status: "needs-review" })))).toEqual({ done: false, stage: "Admin Review" });
    expect(progressFor(n({ title: "Ready for publication" }), lookups(skill({ status: "published" })))).toEqual({ done: true, stage: "Approved" });
    expect(progressFor(n({ title: "New feedback" }), lookups(skill({ status: "needs-review" })))).toEqual({ done: true, stage: "Admin Review" });
    expect(progressFor(n({ title: "Skill approved" }), lookups(skill({ status: "published" })))).toEqual({ done: false, stage: "" });
    expect(progressFor(n({}), lookups(undefined))).toEqual({ done: false, stage: "" });
  });
  it("marks a role request done once the person has a role", () => {
    const pending: User = { email: "new@example.com", name: "New", persona: "", role: "No role yet", initials: "N", status: "pending", sub: "" };
    expect(progressFor(n({ skillId: "user:new@example.com", title: "Role requested" }), lookups(undefined, pending))).toEqual({ done: false, stage: "" });
    expect(progressFor(n({ skillId: "user:new@example.com", title: "Role requested" }), lookups(undefined, { ...pending, status: "active", persona: "skills-creator", role: "Skills Creator" }))).toEqual({ done: true, stage: "Role assigned · Skills Creator" });
    expect(hrefFor(n({ skillId: "user:new@example.com" }))).toBe("/");
    expect(hrefFor(n({ skillId: "s1" }))).toBe("/skills/s1");
  });
});
