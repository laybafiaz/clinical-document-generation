import { describe, expect, it } from "vitest";
import { crumbs, pageTitle } from "@/components/AppTopbar";
import { NAV_ITEMS, visibleNav } from "@/components/RailNav";
import { namePage, pageName } from "@/lib/pageName";
describe("Knowledge in the shell", () => {
  it("sits after Skill Studio for signed-in users", () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual(["Home", "DocGen", "Skill Studio", "Knowledge"]);
    expect(NAV_ITEMS[3].isActive("/knowledge/sources/synthetic-a")).toBe(true);
    expect(visibleNav({ persona: "administrator" }, (area) => area === "home").map((item) => item.href)).toEqual(["/"]);
  });
  it("names sources in the breadcrumb and browser tab", () => {
    expect(crumbs("/knowledge/sources/synthetic-a", "skills-creator", "Synthetic source").map((c) => c.label)).toEqual([
      "Home",
      "Knowledge",
      "Sources",
      "Synthetic source",
    ]);
    expect(pageTitle("/knowledge/sources")).toBe("DocGen - Knowledge");
  });
  it("keeps page names tied to their path", () => {
    const release = namePage("/knowledge/sources/synthetic-a", "Synthetic source");
    expect(pageName("/knowledge/sources/synthetic-a")).toBe("Synthetic source");
    expect(pageName("/knowledge/sources/synthetic-b")).toBeNull();
    release();
    expect(pageName("/knowledge/sources/synthetic-a")).toBeNull();
  });
});
