import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { documentFilePath } from "@/server/skills/workspace";
import { fixedWording, inspectTemplate, sectionsOf, tablesFromText, templateFiles } from "@/server/skill-sessions/template";
import { SkillRecord } from "@/shared/api/skills";

function skillWith(files: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}) {
  return SkillRecord.parse({
    id: "s1",
    name: "Test Skill",
    files: files.map((f, i) => ({ id: `f${i}`, stage: "creation", content_type: "", size: 0, uploaded_by: "", ...f })),
    ...overrides,
  });
}

function docxBytesWithTables(paragraphs: string[], tables: string[][][]): Buffer {
  const paraXml = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
  const tableXml = tables
    .map(
      (rows) =>
        "<w:tbl>" +
        rows
          .map((cells) => "<w:tr>" + cells.map((c) => `<w:tc><w:p><w:r><w:t>${c}</w:t></w:r></w:p></w:tc>`).join("") + "</w:tr>")
          .join("") +
        "</w:tbl>",
    )
    .join("");
  const xml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paraXml +
    tableXml +
    "</w:body></w:document>";
  return Buffer.from(zipSync({ "word/document.xml": strToU8(xml) }));
}

describe("sectionsOf precedence", () => {
  it("prefers N.0 Title lines once there are at least 3", () => {
    const text = ["1.0 Purpose", "Some text.", "2.0 Scope", "More text.", "3.0 Procedure", "Even more.", "Contents"].join("\n");
    expect(sectionsOf(text)).toEqual([
      { name: "Purpose", content: "1" },
      { name: "Scope", content: "2" },
      { name: "Procedure", content: "3" },
    ]);
  });

  it("falls back to dotted numbered lines when fewer than 3 N.0 lines exist", () => {
    const text = ["1 Purpose", "Some text.", "1.1 Sub thing", "more", "2 Scope", "More text."].join("\n");
    expect(sectionsOf(text)).toEqual([
      { name: "Purpose", content: "1" },
      { name: "Sub thing", content: "1.1" },
      { name: "Scope", content: "2" },
    ]);
  });

  it("falls back to # headings, skipping boilerplate names", () => {
    const text = ["# Title", "## Purpose", "text", "## Scope", "text", "### Contents", "skip me", "## Version", "skip too"].join("\n");
    expect(sectionsOf(text)).toEqual([
      { name: "Title", content: "1" },
      { name: "Purpose", content: "2" },
      { name: "Scope", content: "3" },
    ]);
  });

  it("returns no sections for text with none of the above", () => {
    expect(sectionsOf("Just some prose with no headings at all.")).toEqual([]);
  });
});

describe("fixedWording", () => {
  it("collects quoted runs of 12+ chars and _FIXED-matching lines, capped at 20", () => {
    const text = [
      "Some intro text.",
      '"This exact phrase must never move around" is quoted here.',
      "Never change the title block.",
      "This is mandatory text for the cover page.",
      "Exceptions must be approved by QA.",
    ].join("\n");
    expect(fixedWording(text)).toEqual([
      "This exact phrase must never move around",
      '"This exact phrase must never move around" is quoted here.',
      "Never change the title block.",
      "This is mandatory text for the cover page.",
      "Exceptions must be approved by QA.",
    ]);
  });

  it("caps at 20 entries", () => {
    const lines = Array.from({ length: 25 }, (_, i) => `Never delete section ${i} of this document.`);
    expect(fixedWording(lines.join("\n"))).toHaveLength(20);
  });
});

describe("templateFiles", () => {
  it("prefers files tagged kind template", () => {
    const skill = skillWith([
      { name: "input.md", kind: "reference" },
      { name: "out.docx", kind: "template" },
    ]);
    expect(templateFiles(skill).map((f) => f.name)).toEqual(["out.docx"]);
  });

  it("falls back to the first named creator file when none is tagged template", () => {
    const skill = skillWith([{ name: "a.md", kind: "reference" }, { name: "b.md", kind: "reference" }]);
    expect(templateFiles(skill).map((f) => f.name)).toEqual(["a.md"]);
  });
});

describe("tablesFromText", () => {
  it("spots table-like headers via the five hard-coded line patterns", () => {
    const text = ["Random line", "Table 3: Risk & Controls", "Risk Control Frequency Owner", "Role Responsibility", "Version Author Date", "unrelated"].join(
      "\n",
    );
    expect(tablesFromText(text)).toEqual(["Table 3: Risk & Controls", "Risk Control Frequency Owner", "Role Responsibility", "Version Author Date"]);
  });
});

describe("inspectTemplate", () => {
  it("returns empty/incomplete when no files are attached", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([]);
    expect(await inspectTemplate(objects, skill)).toEqual({ filename: "", sections: [], tables: [], fixedWording: [], complete: false });
  });

  it("reads DOCX tables via w:tbl -> first six w:t cell texts, and sections/fixed wording from the body text", async () => {
    const objects = new MemoryObjectStore();
    const data = docxBytesWithTables(
      ["1.0 Purpose", "Some text about purpose that keeps going on for a while so it is long.", "2.0 Scope", "More text.", "3.0 Procedure", "Even more text. Never rewrite fixed wording in this section."],
      [[["Role", "Responsibility"], ["QA", "Review"]], [["Version"]]],
    );
    const skill = skillWith([{ name: "full-template.docx", kind: "template" }]);
    await objects.writeBytes(documentFilePath(skill.id, "full-template.docx"), data, "application/vnd.docx");
    const outline = await inspectTemplate(objects, skill);
    expect(outline).toEqual({
      filename: "full-template.docx",
      sections: [
        { name: "Purpose", content: "1" },
        { name: "Scope", content: "2" },
        { name: "Procedure", content: "3" },
      ],
      tables: ["Role Responsibility QA Review", "Version"],
      fixedWording: ["Even more text. Never rewrite fixed wording in this section."],
      complete: true,
    });
  });

  it("picks the first complete outline, most recently attached file first", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([
      { name: "old.md", kind: "template" },
      { name: "new.md", kind: "template" },
    ]);
    await objects.writeText(documentFilePath(skill.id, "old.md"), "no sections here at all", "text/markdown");
    await objects.writeText(documentFilePath(skill.id, "new.md"), "1.0 Purpose\ntext\n2.0 Scope\ntext\n3.0 Procedure\ntext", "text/markdown");
    const outline = await inspectTemplate(objects, skill);
    expect(outline.filename).toBe("new.md");
    expect(outline.complete).toBe(true);
  });
});
