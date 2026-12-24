import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { documentFilePath } from "@/server/skills/workspace";
import {
  CREATE_FROM_SOURCES,
  INLINE_TYPES,
  PER_FILE_CHARS,
  TOTAL_CHARS,
  applyFileRoles,
  captureJobType,
  fileText,
  formatSourceExcerpts,
  inlineAttachments,
  mentionNotes,
  resolveUserText,
  sourceExcerpts,
} from "@/server/skill-sessions/sources";
import { SkillRecord } from "@/shared/api/skills";

function skillWith(files: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}) {
  return SkillRecord.parse({
    id: "s1",
    name: "Test Skill",
    files: files.map((f, i) => ({ id: `f${i}`, stage: "creation", content_type: "", size: 0, uploaded_by: "", ...f })),
    ...overrides,
  });
}

function docxBytes(paragraphs: string[]): Buffer {
  const xml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("") +
    "</w:body></w:document>";
  const zipped = zipSync({ "word/document.xml": strToU8(xml) });
  return Buffer.from(zipped);
}

function pptxBytes(slides: Record<string, string>): Buffer {
  const files: Record<string, Uint8Array> = {};
  for (const [path, text] of Object.entries(slides)) {
    const xml =
      '<?xml version="1.0"?><sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      `<a:t>${text}</a:t></sld>`;
    files[path] = strToU8(xml);
  }
  return Buffer.from(zipSync(files));
}

describe("fileText", () => {
  it("keeps DOCX paragraphs apart, separated by a blank line", () => {
    expect(fileText("report.docx", docxBytes(["Alpha", "Beta"]))).toBe("Alpha\n\nBeta");
  });

  describe("a Word part that opens many elements and closes none", () => {
    const wrap = (body: string) =>
      Buffer.from(zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`) }));
    const N = 50_000;
    const TABLE = "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>";
    const shapes: Record<string, string> = {
      "2 MiB of closed paragraphs, then a table": "<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>".repeat(Math.ceil((2 * 1024 * 1024) / 36)) + TABLE,
      "50,000 closed empty tables, then a paragraph": "<w:tbl></w:tbl>".repeat(N) + "<w:p><w:r><w:t>Tail</w:t></w:r></w:p>",
      "50,000 unclosed paragraphs, then a table": "<w:p>".repeat(N) + TABLE,
      "50,000 unclosed tables": "<w:tbl>".repeat(N),
      "50,000 unclosed cells": `<w:tbl><w:tr>${"<w:tc>".repeat(N)}</w:tr></w:tbl>`,
      "50,000 unclosed rows": `<w:tbl>${"<w:tr>".repeat(N)}</w:tbl>`,
      "50,000 unclosed text runs in a paragraph": `<w:p>${"<w:t>".repeat(N)}</w:p>`,
      "50,000 unclosed text runs and no paragraph": "<w:t>".repeat(N),
    };
    for (const [name, body] of Object.entries(shapes)) {
      it(`reads ${name} in under 500 ms`, () => {
        const data = wrap(body);
        const started = Date.now();
        fileText("report.docx", data);
        expect(Date.now() - started).toBeLessThan(500);
      });
    }

    it("reads 50,000 unclosed slide text runs in under 500 ms", () => {
      const data = Buffer.from(zipSync({ "ppt/slides/slide1.xml": strToU8(`<p:sld>${"<a:t>".repeat(N)}</p:sld>`) }));
      const started = Date.now();
      fileText("deck.pptx", data);
      expect(Date.now() - started).toBeLessThan(500);
    });

    it("keeps every paragraph of a cell that holds a nested table, in order", () => {
      const q = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const nested = (text: string) => `<w:tbl><w:tr><w:tc>${q(text)}</w:tc></w:tr></w:tbl>`;
      const body = `<w:tbl><w:tr><w:tc>${q("o1")}${nested("in")}${q("o2")}${nested("in2")}${q("o3")}</w:tc></w:tr></w:tbl>${q("tail")}`;
      const text = fileText("report.docx", wrap(body));
      for (const word of ["o1", "in", "o2", "in2", "o3", "tail"]) expect(text).toContain(word);
      const order = ["o1", "in", "o2", "in2", "o3", "tail"].map((word) => text.indexOf(word));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it("keeps every paragraph around a nested table that holds a self-closing row or cell", () => {
      const q = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const body = `<w:tbl><w:tr><w:tc>${q("o1")}<w:tbl><w:tr/><w:tr><w:tc>${q("in")}</w:tc><w:tc/></w:tr></w:tbl>${q("o2")}</w:tc></w:tr><w:tr><w:tc>${q("row2")}</w:tc></w:tr></w:tbl>${q("tail")}`;
      const text = fileText("report.docx", wrap(body));
      const order = ["o1", "in", "o2", "row2", "tail"].map((word) => text.indexOf(word));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it("keeps every paragraph around a self-closing table, row or cell at each nesting level", () => {
      const q = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const cells = [
        `${q("a")}<w:tbl/>${q("b")}`,
        `${q("a")}<w:tbl><w:tr/><w:tr><w:tc>${q("n")}</w:tc></w:tr></w:tbl>${q("b")}`,
        `${q("a")}<w:tbl><w:tr><w:tc><w:tbl/>${q("n")}</w:tc></w:tr></w:tbl>${q("b")}`,
        `${q("a")}<w:tbl><w:tr><w:tc><w:tbl><w:tr><w:tc/><w:tc><w:tbl/>${q("n")}</w:tc></w:tr></w:tbl>${q("m")}</w:tc></w:tr></w:tbl>${q("b")}`,
      ];
      for (const cell of cells) {
        const text = fileText("report.docx", wrap(`<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr><w:tr><w:tc>${q("row2")}</w:tc></w:tr></w:tbl>${q("after")}`));
        const order = ["a", "b", "row2", "after"].map((word) => text.search(new RegExp(`(?:^|[^a-z0-9])${word}(?:$|[^a-z0-9])`)));
        expect(order.every((at) => at >= 0)).toBe(true);
        expect(order[2]).toBeLessThan(order[3]);
      }
    });

    it("reads the same text as before: tables with their rows, tabs, breaks, empty paragraphs and an unclosed opener", () => {
      const body =
        '<w:p w:rsidR="1"><w:r><w:t>One</w:t><w:tab/><w:t xml:space="preserve"> two</w:t><w:br/><w:t>three</w:t></w:r></w:p><w:p/>' +
        "<w:tbl><w:tblPr/><w:tr><w:trPr/><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>C1</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>" +
        "<w:p><w:pPr><w:pStyle w:val=\"H\"/></w:pPr><w:r><w:t>Last &amp; end</w:t></w:r></w:p><w:p><w:r><w:t>Never closed";
      expect(fileText("report.docx", wrap(body))).toBe("One\t two\nthree\n\nA1 A2 | B1\nC1 | \n\nLast & end");
    });
  });

  it("joins a DOCX paragraph's runs as one line and keeps a heading on its own line", () => {
    const xml =
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">1. </w:t></w:r><w:r><w:t>Stability</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Assay stayed within </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>limits</w:t></w:r><w:r><w:tab/><w:t>at 25 C.</w:t></w:r></w:p>' +
      "<w:p/>" +
      "<w:p><w:r><w:t>Line one</w:t><w:br/><w:t>Line two</w:t></w:r></w:p>" +
      "</w:body></w:document>";
    const text = fileText("report.docx", Buffer.from(zipSync({ "word/document.xml": strToU8(xml) })));
    expect(text).toBe("1. Stability\n\nAssay stayed within limits\tat 25 C.\n\nLine one\nLine two");
  });

  it("keeps a DOCX with no paragraph markup as one run per line", () => {
    const bytes = Buffer.from(zipSync({ "word/document.xml": strToU8("<w:document><w:t>Alpha</w:t><w:t>Beta</w:t></w:document>") }));
    expect(fileText("report.docx", bytes)).toBe("Alpha\nBeta");
  });

  it("joins PPTX slide text, sorted numerically, as Slide N blocks", () => {
    const bytes = pptxBytes({
      "ppt/slides/slide2.xml": "Second",
      "ppt/slides/slide1.xml": "First",
      "ppt/slides/slide10.xml": "Tenth",
    });
    expect(fileText("deck.pptx", bytes)).toBe("Slide 1\nFirst\n\nSlide 2\nSecond\n\nSlide 10\nTenth");
  });

  it("decodes plain text suffixes as-is", () => {
    for (const suffix of [".md", ".txt", ".csv", ".json", ".html", ".xml"]) {
      expect(fileText(`f${suffix}`, Buffer.from("hello & <world>"))).toBe("hello & <world>");
    }
  });

  it("returns empty for PDFs (no PDF parser in Node) and unknown suffixes", () => {
    expect(fileText("doc.pdf", Buffer.from("whatever"))).toBe("");
    expect(fileText("doc.xyz", Buffer.from("whatever"))).toBe("");
  });

  it("never throws on a corrupt/non-zip DOCX or PPTX", () => {
    expect(fileText("report.docx", Buffer.from("not a zip"))).toBe("");
    expect(fileText("deck.pptx", Buffer.from("not a zip"))).toBe("");
  });

  // Regression: <w:t[^>]*> also matched <w:tr>, <w:tbl>, <w:tc> (the [^>]*
  // absorbed the extra letters after "t"), so a DOCX with a table returned
  // raw XML fragments instead of cell text. Fixed to <w:t\b[^>]*>.
  it("extracts only w:t text nodes, not w:tbl/w:tr/w:tc wrapper tags, from a DOCX table", () => {
    const xml =
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>Intro line</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell A</w:t></w:r></w:p></w:tc>" +
      "<w:tc><w:p><w:r><w:t>Cell B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "</w:body></w:document>";
    const bytes = Buffer.from(zipSync({ "word/document.xml": strToU8(xml) }));
    const text = fileText("report.docx", bytes);
    expect(text).toBe("Intro line\n\nCell A | Cell B");
    expect(text).not.toMatch(/[<>]/);
  });

  // Same bug, same fix, for PPTX's <a:t[^>]*> vs <a:tbl>/<a:tr>/<a:tc>.
  it("extracts only a:t text nodes, not a:tbl/a:tr/a:tc wrapper tags, from a PPTX table", () => {
    const xml =
      '<?xml version="1.0"?><sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<a:t>Intro line</a:t>" +
      "<a:tbl><a:tr><a:tc><a:t>Cell A</a:t></a:tc>" +
      "<a:tc><a:t>Cell B</a:t></a:tc></a:tr></a:tbl>" +
      "</sld>";
    const bytes = Buffer.from(zipSync({ "ppt/slides/slide1.xml": strToU8(xml) }));
    const text = fileText("deck.pptx", bytes);
    expect(text).toBe("Slide 1\nIntro line\nCell A\nCell B");
    expect(text).not.toMatch(/[<>]/);
  });
});

describe("sourceExcerpts / formatSourceExcerpts", () => {
  it("caps each excerpt at PER_FILE_CHARS and the total at TOTAL_CHARS, clipping the last to the remainder", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([
      { name: "a.txt", kind: "reference" },
      { name: "b.txt", kind: "reference" },
      { name: "c.txt", kind: "reference" },
    ]);
    await objects.writeBytes(documentFilePath("s1", "a.txt"), Buffer.from("X".repeat(5000)), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "b.txt"), Buffer.from("Y".repeat(5000)), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "c.txt"), Buffer.from("Z".repeat(5000)), "application/octet-stream");

    const excerpts = await sourceExcerpts(objects, skill);
    expect(excerpts).toHaveLength(3);
    expect(excerpts[0].text).toHaveLength(PER_FILE_CHARS);
    expect(excerpts[1].text).toHaveLength(PER_FILE_CHARS);
    expect(excerpts[2].text).toHaveLength(TOTAL_CHARS - 2 * PER_FILE_CHARS);
    expect(excerpts.reduce((n, e) => n + e.text.length, 0)).toBeLessThanOrEqual(TOTAL_CHARS);

    expect(formatSourceExcerpts(excerpts)).toContain("### a.txt (reference)");
  });

  it("stops entirely once the total budget is exhausted (a 4th file is dropped)", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([
      { name: "a.txt", kind: "reference" },
      { name: "b.txt", kind: "reference" },
      { name: "c.txt", kind: "reference" },
      { name: "d.txt", kind: "reference" },
    ]);
    for (const name of ["a.txt", "b.txt", "c.txt", "d.txt"]) {
      await objects.writeBytes(documentFilePath("s1", name), Buffer.from("X".repeat(5000)), "application/octet-stream");
    }
    const excerpts = await sourceExcerpts(objects, skill);
    expect(excerpts.map((e) => e.name)).toEqual(["a.txt", "b.txt", "c.txt"]);
  });

  it("restricts to reference-only sources when restrict_sources is set", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith(
      [
        { name: "ref.txt", kind: "reference" },
        { name: "tmpl.txt", kind: "template" },
      ],
      { restrict_sources: true },
    );
    await objects.writeBytes(documentFilePath("s1", "ref.txt"), Buffer.from("hello"), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "tmpl.txt"), Buffer.from("world"), "application/octet-stream");
    const excerpts = await sourceExcerpts(objects, skill);
    expect(excerpts.map((e) => e.name)).toEqual(["ref.txt"]);
  });

  it("gives an unreadable file the fixed note instead of body text", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([{ name: "weird.xyz", kind: "reference" }]);
    await objects.writeBytes(documentFilePath("s1", "weird.xyz"), Buffer.from("binary"), "application/octet-stream");
    const excerpts = await sourceExcerpts(objects, skill);
    expect(excerpts[0]).toEqual({
      name: "weird.xyz",
      kind: "reference",
      text: "",
      note: "Unreadable as text. Treat the filename as the document type only.",
    });
    expect(formatSourceExcerpts(excerpts)).toBe(
      "### weird.xyz (reference)\nUnreadable as text. Treat the filename as the document type only.",
    );
  });

  it("formats '(none)' for no excerpts", () => {
    expect(formatSourceExcerpts([])).toBe("(none)");
  });
});

describe("inlineAttachments", () => {
  it("returns PDF/image/video attachments, in order, within a running byte budget", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([
      { name: "a.pdf", kind: "reference" },
      { name: "b.png", kind: "reference" },
      { name: "notes.txt", kind: "reference" },
    ]);
    await objects.writeBytes(documentFilePath("s1", "a.pdf"), Buffer.from("X".repeat(10)), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "b.png"), Buffer.from("Y".repeat(10)), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "notes.txt"), Buffer.from("hi"), "application/octet-stream");

    const attachments = await inlineAttachments(objects, skill, 1000);
    expect(attachments.map((a) => ({ name: a.name, mimeType: a.mimeType }))).toEqual([
      { name: "a.pdf", mimeType: INLINE_TYPES[".pdf"] },
      { name: "b.png", mimeType: INLINE_TYPES[".png"] },
    ]);
  });

  it("drops a file once the running budget is spent", async () => {
    const objects = new MemoryObjectStore();
    const skill = skillWith([
      { name: "a.pdf", kind: "reference" },
      { name: "b.png", kind: "reference" },
    ]);
    await objects.writeBytes(documentFilePath("s1", "a.pdf"), Buffer.from("X".repeat(10)), "application/octet-stream");
    await objects.writeBytes(documentFilePath("s1", "b.png"), Buffer.from("Y".repeat(10)), "application/octet-stream");
    const attachments = await inlineAttachments(objects, skill, 10);
    expect(attachments.map((a) => a.name)).toEqual(["a.pdf"]);
  });
});

describe("applyFileRoles", () => {
  it('labels a mentioned file "use X as the template" as template', () => {
    const skill = skillWith([{ name: "report.docx", kind: "reference" }]);
    applyFileRoles(skill, "Use report.docx as the template.");
    expect(skill.files[0].kind).toBe("template");
  });

  it('labels "A and B are inputs" as reference for both', () => {
    const skill = skillWith([
      { name: "sales.docx", kind: "reference" },
      { name: "metrics.docx", kind: "reference" },
    ]);
    applyFileRoles(skill, "sales.docx and metrics.docx are inputs.");
    expect(skill.files.map((f) => f.kind)).toEqual(["reference", "reference"]);
  });

  it('labels the implied output file from "the output example is C"', () => {
    const skill = skillWith([
      { name: "finalreport.docx", kind: "reference" },
      { name: "other.docx", kind: "reference" },
    ]);
    applyFileRoles(skill, "The output example is finalreport.docx.");
    expect(skill.files[0].kind).toBe("training");
    expect(skill.files[1].kind).toBe("reference");
  });

  it("labels a filename containing \"template\" as template by filename fallback", () => {
    const skill = skillWith([{ name: "my_template.docx", kind: "reference" }]);
    applyFileRoles(skill, "");
    expect(skill.files[0].kind).toBe("template");
  });

  it("never labels a workbook the template from its name, nor as the one file when the message says there is a template", () => {
    const named = skillWith([{ name: "batch_template.xlsx", kind: "reference" }, { name: "layout_template.docx", kind: "reference" }]);
    applyFileRoles(named, "");
    expect(named.files.map((f) => f.kind)).toEqual(["reference", "template"]);
    const lone = skillWith([{ name: "results.xlsx", kind: "reference" }]);
    applyFileRoles(lone, "There is a template for this document.");
    expect(lone.files[0].kind).toBe("reference");
  });

  it("labels a filename matching the example-name pattern as training by filename fallback", () => {
    const skill = skillWith([{ name: "golden_example.docx", kind: "reference" }]);
    applyFileRoles(skill, "");
    expect(skill.files[0].kind).toBe("training");
  });
});

describe("captureJobType", () => {
  it("proposes the document type from 'output is an X' style phrasing, without setting it", () => {
    const skill = skillWith([]);
    expect(captureJobType(skill, "The output is an adverse event narrative.")).toBe("adverse event narrative");
    expect(skill.document_type).toBe("");
  });

  it("proposes nothing, and changes nothing, once the skill has a type", () => {
    const skill = { ...skillWith([]), document_type: "Clinical study protocol" };
    expect(captureJobType(skill, "The output is an adverse event narrative.")).toBeNull();
    expect(skill.document_type).toBe("Clinical study protocol");
  });

  it("is what applyFileRoles returns for the caller to surface", () => {
    const skill = skillWith([{ name: "notes.docx", kind: "reference" }]);
    expect(applyFileRoles(skill, "The output is an adverse event narrative.")).toBe("adverse event narrative");
    expect(skill.document_type).toBe("");
    expect(applyFileRoles(skill, "")).toBeNull();
  });
});

describe("mentionNotes", () => {
  it("returns a single string with a note for a mentioned file that is not attached", () => {
    const skill = skillWith([{ name: "report.docx", kind: "reference" }]);
    const note = mentionNotes(skill, "I do not have budget.xlsx attached? what about it");
    expect(note).toContain("I do not have budget.xlsx attached. Attached now: report.docx.");
  });

  it("asks which role an unlabeled attached file plays, when some file was mentioned", () => {
    const skill = skillWith([
      { name: "report.docx", kind: "reference" },
      { name: "extra.docx", kind: "reference" },
    ]);
    const note = mentionNotes(skill, "report.docx is the template");
    expect(note).toBe("You also attached extra.docx. Is each one a template, input, or an output file?");
  });

  it("adds nothing to a message that names no file: the model answers it", () => {
    expect(mentionNotes(skillWith([{ name: "report.docx", kind: "reference" }]), "make the references alphabetical")).toBe("");
    expect(mentionNotes(skillWith([]), "hello there how are you")).toBe("");
  });

  it("returns empty for a blank message or the fixed create-from-sources text", () => {
    const skill = skillWith([{ name: "report.docx", kind: "reference" }]);
    expect(mentionNotes(skill, "   ")).toBe("");
    expect(mentionNotes(skill, CREATE_FROM_SOURCES)).toBe("");
  });
});

describe("resolveUserText", () => {
  it("falls back to the fixed create-from-sources text when blank and files are attached", () => {
    const skill = skillWith([{ name: "report.docx", kind: "reference" }]);
    expect(resolveUserText(skill, "  ")).toBe(CREATE_FROM_SOURCES);
  });

  it("stays blank when blank and no files are attached", () => {
    const skill = skillWith([]);
    expect(resolveUserText(skill, "  ")).toBe("");
  });

  it("returns the trimmed text when non-blank", () => {
    const skill = skillWith([]);
    expect(resolveUserText(skill, "  hello  ")).toBe("hello");
  });
});
