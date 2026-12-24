import { describe, expect, it } from "vitest";
import { visibleChips } from "@/lib/navChips";
import type { NavArea } from "@/lib/rbac";

function access(...open: NavArea[]) {
  return (area: NavArea) => open.includes(area);
}

describe("visibleChips", () => {
  it("keeps a chip whose area is open and drops one whose area is closed", () => {
    expect(visibleChips("Open DocGen to start a document.", access("docgen"))).toEqual([
      { label: "DocGen", href: "/docgen" },
    ]);
    expect(visibleChips("Open DocGen to start a document.", access())).toEqual([]);
  });

  it("shows a chip with no area (Notifications) regardless of access", () => {
    expect(visibleChips("Check your Notifications.", access())).toEqual([
      { label: "Notifications", href: "/notifications" },
    ]);
  });

  it("returns one chip per label even when the text names it twice", () => {
    expect(visibleChips("DocGen, then DocGen again.", access("docgen"))).toEqual([
      { label: "DocGen", href: "/docgen" },
    ]);
  });

  it("returns every open area the text names, in NAV_CHIPS order", () => {
    expect(
      visibleChips("Skill Studio, DocGen and Library all help here.", access("skills", "docgen", "knowledge")),
    ).toEqual([
      { label: "Skill Studio", href: "/skills" },
      { label: "DocGen", href: "/docgen" },
      { label: "Sources", href: "/knowledge/sources" },
    ]);
  });

  it("returns nothing when the text names no chip", () => {
    expect(visibleChips("Nothing relevant here.", access("skills", "docgen", "knowledge", "home"))).toEqual([]);
  });
});
