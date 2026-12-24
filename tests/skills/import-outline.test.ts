import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSkill } from "@/lib/skill";
import { renderMarkdown } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";

// A skill as Skill Studio holds it: its own instructions, then the sections of
// the document it writes. One section is titled like an instruction heading.
const studioSkill = SkillRecord.parse({
  id: "erd-skill",
  name: "Docgen Web Erd",
  department: "Engineering",
  skill_type: "orchestration",
  status: "draft",
  version: "01",
  description: "Writes the persistence ERD.",
  do_not_use: "Not for runtime schemas.",
  instructions: "Use the named sources only.",
  guardrails: "Never invent a table.",
  criteria: "Every entity is cited.",
  structuring_questions: ["Is phase 2 in scope?"],
  verbatim_text: "Confidential.",
  sections: [
    { name: "Purpose", content: "**Expectation:** Why the store exists.\n**Sources:** protocol" },
    { name: "Docgen Web Erd", content: "The entities and their keys." },
  ],
  files: [{ id: "f1", name: "erd.pdf", kind: "reference", stage: "creation" }],
});

describe("a skill exported from Skill Studio and imported for generation", () => {
  const parsed = parseSkill(renderMarkdown(studioSkill));

  it("reads only the document's sections, never the skill's own instruction headings", () => {
    expect(parsed.sections.map((s) => s.heading)).toEqual(["1. Purpose", "2. Docgen Web Erd"]);
  });

  it("keeps a section titled like an instruction heading, with its expectation and sources", () => {
    expect(parsed.sections[0]).toMatchObject({ id: "purpose", expectation: "Why the store exists.", sources: ["protocol"] });
  });

  it("reads a section without a Sources line as naming no sources", () => {
    expect(parsed.sections[1]).toMatchObject({ id: "docgen-web-erd", expectation: "The entities and their keys.", sources: [] });
  });
  it("ends a section's last label at its metadata block, so the JSON is never read as its value", () => {
    const withMetadata = SkillRecord.parse({
      ...studioSkill,
      sections: [
        {
          name: "Purpose",
          content: "**Expectation:** Why the store exists.\n**Sources:** protocol, schema",
          metadata: { source_mapping: [{ source: "protocol synopsis" }] },
        },
      ],
    });
    expect(parseSkill(renderMarkdown(withMetadata)).sections[0]).toMatchObject({
      expectation: "Why the store exists.",
      sources: ["protocol", "schema"],
    });
  });
});

describe("skills that are not Skill Studio exports", () => {
  it("still read every anchored section of a bundled skill", () => {
    const raw = readFileSync(path.join(process.cwd(), "src/data/skills/product-quality-summary.md"), "utf8");

    expect(parseSkill(raw).sections).toHaveLength(7);
  });

  it("read every unanchored H2 as a section except the instruction headings", () => {
    const raw = "## Purpose\n\nWhy.\n\n## Background\n\n**Expectation:** The history.\n\n## Guardrails\n\nNever guess.\n\n## Results\n\n**Expectation:** The outcome.";

    expect(parseSkill(raw).sections.map((s) => s.id)).toEqual(["background", "results"]);
  });

  it("read only the anchored headings when a skill mixes anchored and unanchored ones", () => {
    const raw = "## Notes for authors\n\nKeep it short.\n\n## 1. Background {#background}\n\n**Expectation:** The history.";

    expect(parseSkill(raw).sections.map((s) => s.id)).toEqual(["background"]);
  });
});
