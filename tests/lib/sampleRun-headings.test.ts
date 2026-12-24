// The compare view reads headings and section ids with copies of the server's rules (lib/sampleRun.ts), so a test
// holds each copy equal to the original it mirrors.
import { describe, expect, it } from "vitest";
import { normalHeading } from "@/server/render/templateMap";
import { sectionAnchor, sectionMetadataByAnchor } from "@/server/skills/workspace";
import { headingKey, sectionAnchorOf, sectionIdsOf } from "@/lib/sampleRun";
import { SkillRecord } from "@/shared/api/skills";

const HEADINGS = ["1. Study summary", "2.1 Safety and tolerability", "  A. Dose  table ", "IV) Appendix: tables", "Results (Phase 3)", "3.", "!!!", "Étude clinique", "1.0 Introduction", "Q&amp;A session", "Risk &lt;b&gt; &quot;benefit&quot;", "Dose &#38; route", "Dose &#x26; route", "It&apos;s here", "&amp;lt; literal"];

describe("headingKey", () => {
  it("matches the template map's normaliser on numbered, spaced and punctuated headings", () => {
    for (const heading of HEADINGS) expect(headingKey(heading), heading).toBe(normalHeading(heading));
  });

  it("drops a typed number and reads punctuation as one hyphen", () => {
    expect(headingKey("2.1 Safety and tolerability")).toBe("safety-and-tolerability");
    expect(headingKey("Safety, and  Tolerability")).toBe("safety-and-tolerability");
    expect(headingKey("!!!")).toBe("");
    expect(headingKey("Q&amp;A session")).toBe("q-a-session");
  });
});

describe("sectionAnchorOf and sectionIdsOf", () => {
  it("anchor a name as skill.md does", () => {
    for (const [index, name] of [[1, "Study summary"], [2, "PK / PD table"], [3, "!!!"], [4, ""]] as const) {
      expect(sectionAnchorOf(index, name)).toBe(sectionAnchor(index, name));
    }
  });

  it("number the sections the way skill.md renders them, skipping an empty one", () => {
    const sections = [
      { name: "Study summary", content: "**Expectation:** x" },
      { name: "", content: "", metadata: null },
      { name: "", content: "Prose with no name." },
      { name: "Safety", content: "" },
    ];
    const ids = sectionIdsOf(sections);
    expect(ids).toEqual(["study-summary", "", "section-2", "safety"]);
    const record = SkillRecord.parse({ id: "s1", name: "S", owner: "a@b.invalid", sections: sections.map((section, i) => ({ ...section, metadata: i === 1 ? null : { n: i } })) });
    expect([...sectionMetadataByAnchor(record).keys()]).toEqual(ids.filter(Boolean));
  });
});

describe("a character reference past U+10FFFF", () => {
  it("is left as written by both readers, never thrown on, and the two stay equal", () => {
    for (const heading of ["Tables &#99999999; and figures", "Second &#x110000; heading", "&#1114112;", "Fine &#38; &#x26; &#1114111;"]) {
      expect(() => headingKey(heading), heading).not.toThrow();
      expect(() => normalHeading(heading), heading).not.toThrow();
      expect(headingKey(heading), heading).toBe(normalHeading(heading));
    }
    expect(headingKey("Tables &#99999999; and figures")).toBe("tables-99999999-and-figures");
  });
});
