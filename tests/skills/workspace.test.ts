import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import {
  artifactName, chatJsonPath, composeMarkdown, documentFilePath, fileSkillName, handSections, nextRevisionVersion, normalizeVersion,
  readMessages, recordRevision, renderMarkdown, safeFilename, safeStem, skillMdPath, versionedFilename, withSectionBody, withoutDocumentList, writeWorkspace,
} from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";

const skill = SkillRecord.parse({
  id: "dose-table-review", name: "Dose Table Review", department: "Medical", skill_type: "sub", status: "draft", version: "01",
  description: "Generates the dose table section.", instructions: "Keep the dose table.",
  sections: [{ name: "Dose table", content: "List dose, unit and frequency." }, { name: "", content: "" }],
  files: [{ id: "f1", name: "uspi.pdf", kind: "reference", stage: "creation" }, { id: "f2", name: "result.md", kind: "test-result", stage: "testing" }],
  structuring_questions: ["Is a victim DDI section required?"],
});

describe("names and versions", () => {
  it("drops illegal and unsafe characters, collapses spaces and caps the stem", () => {
    expect(safeStem('Dose: "Table"/v2 <draft>?')).toBe("Dose Tablev2 draft");
    expect(safeStem("Name...")).toBe("Name");
    expect(safeStem("a".repeat(100))).toBe("a".repeat(80));
    expect(safeStem("   ")).toBe("untitled-skill");
    expect(fileSkillName("Dose Table Review")).toBe("DoseTableReview");
  });
  it("keeps only the base name of an upload, lower-cases the suffix and bounds the stem", () => {
    expect(safeFilename("../../etc/passwd.PDF")).toBe("passwd.pdf");
    expect(safeFilename("report.final.DOCX")).toBe("report.final.docx");
    expect(safeFilename("weird:name?.md")).toBe("weirdname.md");
    expect(safeFilename("noext")).toBe("noext");
    expect(safeFilename(`${"b".repeat(100)}.xlsx`)).toBe(`${"b".repeat(80)}.xlsx`); // the stem cap alone (80 + 5 is within the bound)
    expect(safeFilename(`${"b".repeat(100)}.PRESENTATION`)).toBe(`${"b".repeat(67)}.presentation`); // stem plus suffix over the bound
  });
  it("normalises version labels the way the previous backend did", () => {
    expect(["1", "01", "0.4", "1.0", "123", ""].map(normalizeVersion)).toEqual(["01", "01", "04", "10", "23", "01"]);
    expect(["1", "01", "0.4", "1.0", "09"].map(nextRevisionVersion)).toEqual(["01", "02", "04", "10", "10"]);
    expect(versionedFilename("Dose Table Review", "01", new Date("2026-10-01T12:00:00Z"))).toBe("DoseTableReview_v01_20261001");
    expect(artifactName(skill, new Date("2026-10-01T12:00:00Z"))).toBe("DoseTableReview_v01_20261001.md");
  });
  it("builds object keys from validated segments", () => {
    expect(skillMdPath("s1")).toBe("skills/s1/skill.md");
    expect(chatJsonPath("s1")).toBe("skills/s1/chat.json");
    expect(documentFilePath("s1", "a.pdf")).toBe("skills/s1/documents/a.pdf");
    expect(() => documentFilePath("s1", "../x")).toThrow(/path/i);
    expect(() => skillMdPath("a/b")).toThrow(/path/i);
  });
});

describe("skill.md", () => {
  it("composes the canonical document from the record", () => {
    expect(composeMarkdown(skill)).toBe(
      [
        "---", "id: dose-table-review", "title: Dose Table Review", "department: Medical", "type: sub", "status: draft", "---",
        "## Purpose", "", "Generates the dose table section.", "",
        "## Rules", "", "Keep the dose table.", "",
        "## Structuring questions", "", "- Is a victim DDI section required?", "",
        "## 1. Dose table {#dose-table}", "", "**Expectation:** List dose, unit and frequency.", "",
      ].join("\n"),
    );
  });
  it("renders the agent's markdown under server-owned front matter", () => {
    const written = { ...skill, skill_markdown: "---\nid: wrong\nstatus: published\n---\n\n## Purpose\n\nFrom the agent.\n" };
    expect(renderMarkdown(written)).toBe("---\nid: dose-table-review\ntitle: Dose Table Review\ndepartment: Medical\ntype: sub\nstatus: draft\n---\n## Purpose\n\nFrom the agent.\n");
    expect(renderMarkdown(skill)).toBe(composeMarkdown(skill));
  });
  it("writes a section handed to a sub skill as the link alone, with no details", () => {
    const handed = { ...skill, sections: [{ name: "Dose table", content: "List dose, unit and frequency.", metadata: { sub_skill: "dose-lib" } }] };
    expect(composeMarkdown(handed)).toContain(
      "## 1. Dose table {#dose-table}\n\nWritten by the sub skill `dose-lib`: its expectation, sources and rules apply to this section.\n",
    );
    expect(composeMarkdown(handed)).not.toContain("List dose");
    expect(composeMarkdown(handed)).not.toContain("```json");
    const withKind = { ...skill, sections: [{ name: "Dose table", content: "", metadata: { sub_skill: "dose-lib", kind: "evidence" } }] };
    expect(composeMarkdown(withKind)).toContain("apply to this section.\n\n```json\n{\n  \"kind\": \"evidence\"\n}\n```");
  });
  it("replaces one section's block in a written skill.md, by anchor or by title, and leaves the rest", () => {
    const md = "---\nid: x\n---\n## Purpose\n\nP\n\n## 1. Background {#background}\n\n**Expectation:** A.\n\n## 2. PK table {#pk-table}\n\n**Expectation:** B.\n**Sources:** S.\n\n## Verbatim\n\nV\n";
    expect(withSectionBody(md, "pk-table", "PK table", "New body.")).toBe(
      "---\nid: x\n---\n## Purpose\n\nP\n\n## 1. Background {#background}\n\n**Expectation:** A.\n\n## 2. PK table {#pk-table}\n\nNew body.\n\n## Verbatim\n\nV\n",
    );
    expect(withSectionBody("## 3. PK Table\n\nold\n", "other", "pk table", "New body.")).toBe("## 3. PK Table\n\nNew body.\n");
    expect(withSectionBody(md, "missing", "Nothing", "x")).toBeNull();
  });
  it("clears every linked section's details on the record and in its written skill.md", () => {
    const record = SkillRecord.parse({
      id: "x", name: "X",
      sections: [{ name: "Background", content: "**Expectation:** A." }, { name: "PK table", content: "**Expectation:** B.", metadata: { sub_skill: "pk" } }],
      skill_markdown: "---\nid: x\n---\n## 1. Background {#background}\n\n**Expectation:** A.\n\n## 2. PK table {#pk-table}\n\n**Expectation:** B.\n",
    });
    handSections(record);
    expect(record.sections).toEqual([{ name: "Background", content: "**Expectation:** A." }, { name: "PK table", content: "", metadata: { sub_skill: "pk" } }]);
    expect(record.skill_markdown).toBe(
      "---\nid: x\n---\n## 1. Background {#background}\n\n**Expectation:** A.\n\n## 2. PK table {#pk-table}\n\nWritten by the sub skill `pk`: its expectation, sources and rules apply to this section.\n",
    );
  });
  it("removes only the Documents block for readers who must not see file names", () => {
    const md = "---\nid: x\n---\n## Purpose\n\nP\n\n## Documents\n\n- a.pdf\n- b.pdf\n\n## Verbatim\n\nV\n";
    expect(withoutDocumentList(md)).toBe("---\nid: x\n---\n## Purpose\n\nP\n\n## Verbatim\n\nV\n");
    expect(withoutDocumentList("")).toBe("");
  });
  it("writes skill.md and chat.json, records a revision file, and reads the chat back", async () => {
    const objects = new MemoryObjectStore("b");
    const messages = [{ role: "user", text: "Make a dose table skill", created_at: "Today 10:00" }];
    const uris = await writeWorkspace(objects, skill, messages);
    expect(uris).toEqual({ skillMdUri: "gs://b/skills/dose-table-review/skill.md", chatJsonUri: "gs://b/skills/dose-table-review/chat.json" });
    expect(objects.objects.get("skills/dose-table-review/skill.md")?.contentType).toBe("text/markdown; charset=utf-8");
    expect(JSON.parse((await objects.readText("skills/dose-table-review/chat.json"))!)).toEqual({ messages });
    expect(await readMessages(objects, "dose-table-review")).toEqual(messages);
    expect(await readMessages(objects, "nobody")).toEqual([]);
    const revision = await recordRevision(objects, skill, messages, new Date("2026-10-01T12:00:00Z"));
    expect(revision).toBe("gs://b/skills/dose-table-review/DoseTableReview_v01_20261001.md");
    expect(await objects.readText("skills/dose-table-review/DoseTableReview_v01_20261001.md")).toBe(composeMarkdown(skill));
  });
});
