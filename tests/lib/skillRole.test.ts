import { describe, expect, it } from "vitest";
import { findTester, skillPageView, skillRoleOf } from "@/lib/skillRole";

const skill = { owner: "Maya.Patel@example.com", testers: [{ email: "JORDAN.LEE@example.com" }] };
const admin = (email: string) => ({ email, persona: "business-admin" });

describe("skill page by role", () => {
  it("sends a business-admin who is an assigned tester to the studio", () => {
    const role = skillRoleOf(skill, admin("jordan.lee@example.com"));
    expect(role).toBe("tester");
    expect(skillPageView(role)).toBe("studio");
  });
  it("sends a business-admin who is not a tester to the review page", () => {
    const role = skillRoleOf(skill, admin("alex@example.com"));
    expect(role).toBe("reviewer");
    expect(skillPageView(role)).toBe("review");
  });
  it("sends the owner to the studio, whatever the case of the email", () => {
    const role = skillRoleOf(skill, { email: "maya.patel@example.com", persona: "skills-creator" });
    expect(skillPageView(role)).toBe("studio");
  });
  it("gives anyone else a read-only view", () => {
    const role = skillRoleOf(skill, { email: "sarah@example.com", persona: "document-creator" });
    expect(role).toBe("other");
    expect(skillPageView(role)).toBe("readonly");
  });
});

describe("findTester", () => {
  it("matches the signed-in email without regard to case", () => {
    expect(findTester(skill.testers, "Jordan.Lee@example.com")).toBe(skill.testers[0]);
  });
  it("finds nothing for another or missing email", () => {
    expect(findTester(skill.testers, "x@example.com")).toBeUndefined();
    expect(findTester(skill.testers, undefined)).toBeUndefined();
  });
});
