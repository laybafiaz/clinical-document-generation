import { describe, expect, it } from "vitest";
import { allowedActions, allowedPages, canDo, canPage, canonicalPersona } from "@/server/auth/rbac";
import { normalizeEmail } from "@/shared/email";
import { canAccessWith, pathForDefaultPage } from "@/lib/rbac";

describe("rbac", () => {
  it("resolves the older persona ids to the canonical four", () => {
    expect(canonicalPersona("skill-creator")).toBe("skills-creator");
    expect(canonicalPersona("document-author")).toBe("document-creator");
    expect(canonicalPersona("system-admin")).toBe("administrator");
    expect(canonicalPersona("system-administrator")).toBe("administrator");
    expect(canonicalPersona("business-administrator")).toBe("business-admin");
    expect(canonicalPersona(" administrator ")).toBe("administrator");
    expect(canonicalPersona("ceo")).toBeNull();
    expect(canonicalPersona("")).toBeNull();
    expect(canonicalPersona(undefined)).toBeNull();
    expect(canonicalPersona("constructor")).toBeNull();
    expect(canonicalPersona("__proto__")).toBeNull();
  });
  it("keeps the landing-page destinations and actions of each persona", () => {
    expect(allowedPages("skills-creator")).toEqual([
      "home",
      "skills",
      "skill",
      "knowledge",
      "knowledge-review",
      "knowledge-standards",
      "playground",
    ]);
    expect(allowedPages("document-creator")).toEqual([
      "home",
      "documents",
      "document-new",
      "document",
      "skills",
      "skill",
      "knowledge",
      "knowledge-review",
      "knowledge-standards",
      "playground",
    ]);
    expect(allowedPages("business-admin")).toEqual([
      "home",
      "documents",
      "document",
      "skills",
      "skill",
      "knowledge",
      "knowledge-review",
      "knowledge-standards",
      "playground",
    ]);
    expect(allowedPages("administrator")).toEqual(["home", "knowledge", "knowledge-review", "knowledge-benchmarks"]);
    expect(allowedActions("skills-creator")).toEqual(["skill.create", "skill.edit", "skill.eval"]);
    expect(allowedActions("business-admin")).toEqual(["skill.publish"]);
    expect(allowedActions("administrator")).toEqual(["benchmark.read", "user.manage"]);
    expect(allowedActions("document-creator")).toEqual([
      "docgen.create",
      "docgen.generate",
      "docgen.approve",
      "docgen.export",
      "docgen.regenerate",
    ]);
    expect(canDo("business-admin", "skill.publish")).toBe(true);
    expect(canDo("skills-creator", "skill.publish")).toBe(false);
    expect(canPage("administrator", "skills")).toBe(false);
    expect(canDo("skills-creator", "toString")).toBe(false);
    expect(canPage("administrator", "constructor")).toBe(false);
  });
  it("normalises e-mail addresses", () => {
    expect(normalizeEmail(" Maya.Patel@example.com ")).toBe("maya.patel@example.com");
    expect(normalizeEmail(undefined)).toBe("");
    expect(normalizeEmail(null)).toBe("");
  });
});

describe("the DocGen area", () => {
  it("opens for a session that is allowed the documents page", () => {
    expect(canAccessWith(["home", "documents", "skills"], "docgen")).toBe(true);
    expect(canAccessWith(["home", "skills"], "docgen")).toBe(false);
    expect(canAccessWith(["home", "documents", "skills"], "skills")).toBe(true);
    expect(canAccessWith(["home"], "home")).toBe(true);
  });
  it("sends a document author to the documents page", () => {
    expect(pathForDefaultPage("documents")).toBe("/docgen");
    expect(pathForDefaultPage("skills")).toBe("/skills");
  });
});
