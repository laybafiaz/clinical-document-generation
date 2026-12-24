import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { documentFilePath } from "@/server/skills/workspace";
import { alignToTemplate, draftFromDocuments } from "@/server/skill-sessions/offline";
import { SkillRecord } from "@/shared/api/skills";

function skillWith(files: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}) {
  return SkillRecord.parse({
    id: "s1",
    name: "Untitled skill",
    files: files.map((f, i) => ({ id: `f${i}`, stage: "creation", content_type: "", size: 0, uploaded_by: "", ...f })),
    ...overrides,
  });
}

const DEVIATION_MD = `---
title: Deviation Report
---
## Background
**Expectation:** Describe the deviation context clearly for the reader.
**Sources:** deviation-log.md

## Corrective Actions
Always cite the CAPA owner for each action.
Never leave a corrective action without an owner.

**Mandatory text:** "This deviation has been reviewed and approved."
`;

describe("draftFromDocuments", () => {
  it("drafts a skill from a Markdown source with front matter, headings, Always/Never lines and Mandatory text", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([{ name: "deviation-log.md", kind: "reference" }]);
    await objects.writeText(documentFilePath(skill.id, "deviation-log.md"), DEVIATION_MD, "text/markdown");

    const turn = await draftFromDocuments(objects, skill, "please draft from the file");

    expect(turn).not.toBeNull();
    expect(turn!.assistant_message).toBe(
      "I drafted Deviation Report from the attached documents. Review the recipe, then use Optimize to change a rule and generate again.",
    );
    expect(turn!.name).toBe("Deviation Report");
    expect(turn!.description).toBe("Drafts a Deviation Report from the attached documents only.");
    expect(turn!.instructions).toBe(
      "Use only these attached documents: deviation-log.md. Omit facts that are not in those files. Always cite the CAPA owner for each action.",
    );
    expect(turn!.guardrails).toBe("Never invent facts that are not in the attached documents. Never leave a corrective action without an owner.");
    expect(turn!.verbatim_text).toBe("This deviation has been reviewed and approved.");
    expect(turn!.skill_type).toBe("orchestration");
    expect(turn!.sections).toEqual([
      {
        name: "Background",
        content: "**Expectation:** Describe the deviation context clearly for the reader.\n**Sources:** deviation-log.md\n**If missing:** Omit the claim and flag it for the author.",
      },
      {
        name: "Corrective Actions",
        content:
          '**Expectation:** Always cite the CAPA owner for each action.\nNever leave a corrective action without an owner.\n\n**Mandatory text:** "This deviation has been reviewed and approved."\n**Sources:** deviation-log.md\n**If missing:** Omit facts that are not in deviation-log.md.',
      },
    ]);
  });

  it("returns null when nothing attached is readable as text", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([{ name: "image.png", kind: "reference" }]);
    await objects.writeBytes(documentFilePath(skill.id, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    expect(await draftFromDocuments(objects, skill, "draft please")).toBeNull();
  });

  it("returns null when there are no creator files at all", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([]);
    expect(await draftFromDocuments(objects, skill, "draft please")).toBeNull();
  });
});

const TEMPLATE_TEXT = ["1.0 Purpose", "text", "2.0 Scope", "text", "3.0 Procedure", "text", "4.0 Records", "text"].join("\n");

describe("alignToTemplate", () => {
  it("triggers when fewer than max(3, wanted/2) section names overlap, and does not mutate skill.sections itself", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith(
      [{ name: "template.md", kind: "template" }],
      { name: "My Skill", sections: [{ name: "Purpose", content: "x" }] },
    );
    await objects.writeText(documentFilePath(skill.id, "template.md"), TEMPLATE_TEXT, "text/markdown");

    const turn = await alignToTemplate(objects, skill, "draft");

    expect(turn).not.toBeNull();
    expect(turn!.assistant_message).toBe("I read template.md and drafted a My Skill skill with Purpose, Scope, Procedure, Records.");
    expect(turn!.guardrails).toBe(
      "Never invent a number, date, or identifier. Where a value is missing, leave the template placeholder. Never delete a numbered section. Never rewrite fixed wording from the template.",
    );
    expect(turn!.criteria).toBe(
      "Pass if every numbered section is present, fixed wording is unchanged, and every filled value is in the input files or left as a placeholder.",
    );
    expect(turn!.sections.map((s) => s.name)).toEqual(["Purpose", "Scope", "Procedure", "Records"]);
    // The caller applies the turn (controller ruling) - alignToTemplate itself
    // must not have mutated the skill's sections.
    expect(skill.sections).toEqual([{ name: "Purpose", content: "x" }]);
  });

  it("does not trigger when enough section names already overlap", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith(
      [{ name: "template.md", kind: "template" }],
      {
        name: "My Skill",
        sections: [
          { name: "Purpose", content: "x" },
          { name: "Scope", content: "y" },
          { name: "Procedure", content: "z" },
        ],
      },
    );
    await objects.writeText(documentFilePath(skill.id, "template.md"), TEMPLATE_TEXT, "text/markdown");
    expect(await alignToTemplate(objects, skill, "draft")).toBeNull();
  });

  it("triggers on the 'contents ... 1.0' dump heuristic even with enough overlap", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith(
      [{ name: "template.md", kind: "template" }],
      { name: "My Skill", sections: [{ name: "Contents", content: "Contents ... 1.0 Purpose" }] },
    );
    await objects.writeText(documentFilePath(skill.id, "template.md"), TEMPLATE_TEXT, "text/markdown");
    expect(await alignToTemplate(objects, skill, "draft")).not.toBeNull();
  });

  it("triggers when the skill's own name contains 'template', even with enough overlap", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith(
      [{ name: "template.md", kind: "template" }],
      {
        name: "My Template",
        document_type: "Deviation Report",
        sections: [
          { name: "Purpose", content: "x" },
          { name: "Scope", content: "y" },
          { name: "Procedure", content: "z" },
          { name: "Records", content: "w" },
        ],
      },
    );
    await objects.writeText(documentFilePath(skill.id, "template.md"), TEMPLATE_TEXT, "text/markdown");
    expect(await alignToTemplate(objects, skill, "draft")).not.toBeNull();
  });

  it("keeps a skill with more sections than the fewer than 3 headings read from its template", async () => {
    const objects = new MemoryObjectStore();
    const sections = [
      { name: "Summary", content: "x" },
      { name: "Background", content: "y" },
      { name: "Clinical Data", content: "z" },
    ];
    const skill = skillWith([{ name: "template.md", kind: "template" }], { name: "Response Document", sections });
    await objects.writeText(documentFilePath(skill.id, "template.md"), "1.0 Responses including off-label information\ntext", "text/markdown");
    expect(await alignToTemplate(objects, skill, "draft")).toBeNull();

    const single = skillWith([{ name: "template.md", kind: "template" }], { name: "Response Document", sections: [{ name: "Notes", content: "x" }] });
    await objects.writeText(documentFilePath(single.id, "template.md"), "1.0 Responses including off-label information\ntext", "text/markdown");
    expect(await alignToTemplate(objects, single, "draft")).not.toBeNull();
  });

  it("returns null when no template is attached", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([{ name: "input.md", kind: "reference" }]);
    expect(await alignToTemplate(objects, skill, "draft")).toBeNull();
  });
});
