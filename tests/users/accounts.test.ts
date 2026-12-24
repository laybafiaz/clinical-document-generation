import { describe, expect, it } from "vitest";
import { initialsFor, nameFromEmail, newUser, pendingUser, roleLabel, toSummary, withRole, withStatus } from "@/server/users/accounts";
import type { User } from "@/server/users/store";

const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };

describe("account rules", () => {
  it("derives labels, initials and names", () => {
    expect(roleLabel("business-admin")).toBe("Business Administrator");
    expect(roleLabel("skills-creator")).toBe("Skills Creator");
    expect(initialsFor("Maya Patel")).toBe("MP");
    expect(initialsFor("  Cher ")).toBe("C");
    expect(initialsFor("")).toBe("?");
    expect(nameFromEmail("oscar.kennis@example.com")).toBe("Oscar Kennis");
    expect(nameFromEmail("x@example.com")).toBe("X");
  });
  it("creates a user from an administrator's input and refuses bad input with stable codes", () => {
    expect(newUser({ email: " New.Person@example.com ", name: " New Person ", persona: "system-admin" })).toEqual({
      email: "new.person@example.com", name: "New Person", persona: "administrator", role: "System Administrator", initials: "NP", status: "active", sub: "",
    });
    expect(() => newUser({ email: "nope", name: "N", persona: "administrator" })).toThrow(expect.objectContaining({ status: 422, code: "invalid_user" }));
    expect(() => newUser({ email: "a@example.com", name: "  ", persona: "administrator" })).toThrow(expect.objectContaining({ status: 422, code: "invalid_user" }));
    expect(() => newUser({ email: "a@example.com", name: "A", persona: "ceo" })).toThrow(expect.objectContaining({ status: 422, code: "unknown_persona" }));
  });
  it("records a first sign-in as pending without a role", () => {
    expect(pendingUser(" First.Last@example.com ")).toEqual({
      email: "first.last@example.com", name: "First Last", persona: "", role: "No role yet", initials: "FL", status: "pending", sub: "",
    });
  });
  it("assigns roles, activating a pending user, and reports first/changed", () => {
    const pending = pendingUser("first.last@example.com");
    const assigned = withRole(pending, "skill-creator");
    expect(assigned).toEqual({ user: { ...pending, persona: "skills-creator", role: "Skills Creator", status: "active" }, first: true, changed: true });
    expect(withRole(maya, "skills-creator")).toEqual({ user: maya, first: false, changed: false });
    expect(withRole(maya, "business-admin").user.role).toBe("Business Administrator");
    expect(() => withRole(maya, "ceo")).toThrow(expect.objectContaining({ status: 422, code: "unknown_persona" }));
  });
  it("changes status and renders the summary the client reads", () => {
    expect(withStatus(maya, "inactive").status).toBe("inactive");
    expect(toSummary(maya)).toEqual({ email: maya.email, name: "Maya Patel", role: "Skills Creator", skill_count: 0, doc_count: 0, is_online: false, status: "active", persona: "skills-creator" });
  });
});
