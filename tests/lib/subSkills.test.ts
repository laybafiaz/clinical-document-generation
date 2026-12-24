import { describe, expect, it } from "vitest";
import type { SkillSection } from "@/lib/client/backend";
import {
  SUB_SKILL_KEY,
  sectionSubSkill,
  hasSubSkillLinks,
  sectionForHeading,
  sectionHeading,
  showsSectionMenus,
  skillTypeEditable,
  subSkillNotice,
  subSkillOptions,
  subSkillRows,
  subSkillsLocked,
  withSubSkill,
} from "@/lib/subSkills";

const library = [
  { id: "pk-table", name: "PK Table", skill_type: "sub" },
  { id: "nco", name: "Nonclinical Overview", skill_type: "orchestration" },
  { id: "ae-summary", name: "AE Summary", skill_type: "sub" },
];
const own = [
  { id: "nco", name: "Nonclinical Overview", status: "draft", skill_type: "orchestration" },
  { id: "dose-table", name: "Dose Table", status: "draft", skill_type: "sub" },
  { id: "pk-table", name: "PK Table", status: "published", skill_type: "sub" },
  { id: "old-sub", name: "Old Sub", status: "published", skill_type: "sub" },
  { id: "untyped", name: "Untyped", status: "draft" },
];

describe("subSkillOptions", () => {
  it("offers published sub skills, then the creator's own drafts, sorted by name", () => {
    expect(subSkillOptions("nco", library, own)).toEqual([
      { id: "ae-summary", name: "AE Summary", draft: false },
      { id: "dose-table", name: "Dose Table", draft: true },
      { id: "pk-table", name: "PK Table", draft: false },
    ]);
  });

  it("never offers the skill itself, an orchestration skill, or one whose type is unknown", () => {
    const ids = subSkillOptions("ae-summary", library, own).map((option) => option.id);
    expect(ids).not.toContain("ae-summary");
    expect(ids).not.toContain("nco");
    expect(ids).not.toContain("untyped");
  });

  it("does not offer an own published skill the library no longer lists", () => {
    expect(subSkillOptions("nco", library, own).map((option) => option.id)).not.toContain("old-sub");
  });
});

describe("withSubSkill", () => {
  const sections: SkillSection[] = [
    { name: "Background", content: "**Expectation:** Summarise." },
    { name: "PK table", content: "**Expectation:** Tabulate.", metadata: { kind: "evidence" } },
  ];

  it("names the sub skill on the chosen section and keeps its other metadata", () => {
    const next = withSubSkill(sections, 1, "pk-table");
    expect(next[1]).toEqual({ ...sections[1], metadata: { kind: "evidence", [SUB_SKILL_KEY]: "pk-table" } });
    expect(next[0]).toBe(sections[0]);
  });

  it("hands the section back to the skill, dropping metadata left empty", () => {
    const named = withSubSkill(sections, 0, "pk-table");
    expect(withSubSkill(named, 0, "")[0]).toEqual(sections[0]);
    expect(withSubSkill(withSubSkill(sections, 1, "pk-table"), 1, "")[1]).toEqual(sections[1]);
  });

  it("does not change the sections it is given", () => {
    withSubSkill(sections, 1, "pk-table");
    expect(sections[1].metadata).toEqual({ kind: "evidence" });
  });
});

describe("sectionSubSkill and subSkillRows", () => {
  it("reads the named sub skill, and nothing for a missing or malformed one", () => {
    expect(sectionSubSkill({ metadata: { sub_skill: " pk-table " } })).toBe("pk-table");
    expect(sectionSubSkill({ metadata: { sub_skill: 4 } })).toBe("");
    expect(sectionSubSkill({ metadata: null })).toBe("");
    expect(sectionSubSkill({})).toBe("");
  });

  it("lists sections with a name or content, keeping each one's place in the list", () => {
    const rows = subSkillRows([
      { name: "Background", content: "x" },
      { name: "", content: "" },
      { name: "", content: "Unnamed but written", metadata: { sub_skill: "pk-table" } },
    ]);
    expect(rows).toEqual([
      { index: 0, heading: "Background", subSkillId: "" },
      { index: 2, heading: "Section 3", subSkillId: "pk-table" },
    ]);
  });
});

describe("subSkillNotice", () => {
  const options = subSkillOptions("nco", library, own);

  it("says nothing for a section the skill writes, or a published sub skill", () => {
    expect(subSkillNotice("", options)).toBeNull();
    expect(subSkillNotice("pk-table", options)).toBeNull();
  });

  it("says a draft is used by test runs only", () => {
    expect(subSkillNotice("dose-table", options)).toBe("Dose Table is your draft: test runs use it, documents only once it is published.");
  });

  it("says what happens when the named sub skill cannot be used", () => {
    expect(subSkillNotice("gone", options)).toBe(
      "gone is not a sub skill you can use. Test runs will stop until you pick another; documents will write this section from its heading alone.",
    );
  });
});

describe("the section menus and the type toggle", () => {
  const sections: SkillSection[] = [{ name: "Background", content: "x" }, { name: "PK table", content: "y", metadata: { sub_skill: "pk" } }];

  it("shows a menu on each section to the owner of an orchestration skill that can still change", () => {
    expect(showsSectionMenus({ skill_type: "orchestration", status: "draft", sections }, true)).toBe(true);
    expect(showsSectionMenus({ status: "mvp-review", sections }, true)).toBe(true);
    expect(showsSectionMenus({ skill_type: "orchestration", status: "draft", sections }, false)).toBe(false);
    expect(showsSectionMenus({ skill_type: "sub", status: "draft", sections }, true)).toBe(false);
    expect(showsSectionMenus({ skill_type: "orchestration", status: "published", sections }, true)).toBe(false);
    expect(showsSectionMenus({ skill_type: "orchestration", status: "draft", sections: [] }, true)).toBe(false);
  });

  it("finds the section a skill.md heading stands for, by name or by number", () => {
    expect(sectionHeading("## 2. PK table {#pk-table}")).toEqual({ number: 2, title: "PK table" });
    expect(sectionHeading("### Notes")).toBeNull();
    expect(sectionForHeading(sections, "pk table", 9)).toBe(1);
    expect(sectionForHeading(sections, "Renamed", 1)).toBe(0);
    expect(sectionForHeading(sections, "Missing", 5)).toBe(-1);
  });

  it("lets only the owner of a draft change the type, and knows when sections hand their writing on", () => {
    expect(skillTypeEditable({ status: "draft" }, true)).toBe(true);
    expect(skillTypeEditable({ status: "draft" }, false)).toBe(false);
    expect(skillTypeEditable({ status: "mvp-review" }, true)).toBe(false);
    expect(hasSubSkillLinks(sections)).toBe(true);
    expect(hasSubSkillLinks(sections.slice(0, 1))).toBe(false);
  });

  it("locks it on an approved skill", () => {
    expect(subSkillsLocked("published")).toBe(true);
    expect(subSkillsLocked("draft")).toBe(false);
    expect(subSkillsLocked("mvp-review")).toBe(false);
  });
});
