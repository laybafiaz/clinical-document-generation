import { describe, expect, it } from "vitest";
import { fallbackHref } from "@/lib/workspaceSearch";

describe("fallbackHref", () => {
  it("never sends a signed-in person to a login screen", () => {
    expect(fallbackHref("skills please", { signedIn: true, canSkills: false, canDocs: false })).toBe("/");
    expect(fallbackHref("documents", { signedIn: true, canSkills: false, canDocs: false })).toBe("/");
    expect(fallbackHref("library", { signedIn: true, canSkills: false, canDocs: false })).toBe("/");
    expect(fallbackHref("anything", { signedIn: true, canSkills: false, canDocs: true })).toBe("/");
  });

  it("sends a signed-in person to Skill Studio when it's open to them, regardless of the query", () => {
    expect(fallbackHref("documents", { signedIn: true, canSkills: true, canDocs: false })).toBe("/skills");
    expect(fallbackHref("", { signedIn: true, canSkills: true, canDocs: false })).toBe("/skills");
  });

  it("keeps sending a signed-out caller to sign in for the area their query names", () => {
    expect(fallbackHref("skills", { signedIn: false, canSkills: false, canDocs: false })).toBe("/login?next=%2Fskills");
    expect(fallbackHref("documents", { signedIn: false, canSkills: false, canDocs: false })).toBe("/login?next=%2Fdocgen");
    expect(fallbackHref("library", { signedIn: false, canSkills: false, canDocs: false })).toBe("/login?next=%2Flibrary");
  });

  it("keeps opening the area directly for a signed-out caller who already has access", () => {
    expect(fallbackHref("skills", { signedIn: false, canSkills: true, canDocs: false })).toBe("/skills");
    expect(fallbackHref("documents", { signedIn: false, canSkills: false, canDocs: true })).toBe("/docgen");
    expect(fallbackHref("library", { signedIn: false, canSkills: false, canDocs: true })).toBe("/library");
  });

  it("falls back for a signed-out caller whose query names no area", () => {
    expect(fallbackHref("anything else", { signedIn: false, canSkills: false, canDocs: false })).toBe("/");
    expect(fallbackHref("anything else", { signedIn: false, canSkills: true, canDocs: false })).toBe("/skills");
    expect(fallbackHref("anything else", { signedIn: false, canSkills: false, canDocs: true })).toBe("/docgen");
  });
});
