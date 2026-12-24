// The template export where the template or the store is not what it should be: a comments part that cannot be
// read or uses another prefix, a unit whose citations are not inline, a cut at an astral character, and a sub
// skill, which never takes a template. Synthetic templates only.
import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { intakeOf as computeOutline } from "@/server/skills/intake";
import { runGate } from "@/lib/intake";
import { withTemplateGuidance } from "@/server/agents/request";
import { LIMITS } from "@/server/agents/contract";
import { MemoryObjectStore } from "@/server/data/gcs";
import { cutText } from "@/server/render/comments";
import { citationsLine, renderTemplateDocx, type TemplateSection } from "@/server/render/templateDocx";
import { mapTemplateParts } from "@/server/render/templateMap";
import { forgetTemplateMaps, templateMapOf } from "@/server/render/templateMapping";
import { pinTemplate } from "@/server/render/templatePin";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { wellFormedProblem } from "@/server/render/xml";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { CSR_BODY, heading, p, templateDocx, templateParts } from "./templateFixtures";

const decoder = new TextDecoder();
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const COMMENTS_REL = '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>';

const SECTIONS: TemplateSection[] = [
  { sectionId: "introduction", heading: "Introduction", status: "FILLED_CITED", contentMd: "XY-0001 enrolled 40 subjects.", note: "" },
  { sectionId: "safety", heading: "Safety", status: "NEEDS_AUTHOR", contentMd: "[placeholder: awaiting events]", note: "Input 'events' was not provided." },
];
const THREAD = [{ sectionId: "introduction", author: "Sarah Chen", body: "Cite the protocol.", replies: [{ author: "Maya Patel", body: "Done." }] }];

// The CSR template with this comments part related from its document.
function withComments(comments: string) {
  const base = templateParts(CSR_BODY);
  const rels = decoder.decode(base["word/_rels/document.xml.rels"]).replace("</Relationships>", `${COMMENTS_REL}</Relationships>`);
  return { ...base, "word/comments.xml": strToU8(comments), "word/_rels/document.xml.rels": strToU8(rels) };
}

function render(parts: Record<string, Uint8Array>) {
  const result = renderTemplateDocx(parts, mapTemplateParts(parts)!, SECTIONS, { instructionText: "comment", comments: THREAD });
  const written = unzipBounded(result.data)!;
  return { result, written, xml: decoder.decode(written["word/document.xml"]), comments: written["word/comments.xml"] ? decoder.decode(written["word/comments.xml"]) : "" };
}

describe("a template whose comments part cannot take more", () => {
  it("is written without comments: guidance removed, the reason as its line, no reference left dangling", () => {
    const parts = withComments("<w:comments xmlns:w=\"x\"><w:comment>");
    const { result, written, xml } = render(parts);
    expect(result.commentsSkipped).toBe("comments_part_unreadable");
    expect(xml).not.toMatch(/commentRangeStart|commentReference/);
    expect(xml).not.toContain("Describe the background of the study");
    expect(xml).toContain("[placeholder: awaiting events]");
    expect(xml).toMatch(/This section is a value only you can give|The document agents left this section for you/);
    // The template's own (broken) part is left as it was, and nothing else is added.
    expect(written["word/comments.xml"]).toEqual(parts["word/comments.xml"]);
    expect(Object.keys(written).sort()).toEqual(Object.keys(parts).sort());
  });

  it("is written without comments when its root is not the comments element of the main namespace", () => {
    const { result, xml } = render(withComments('<?xml version="1.0"?>\n<ns0:comments xmlns:ns0="urn:not-word"/>'));
    expect(result.commentsSkipped).toBe("comments_part_unreadable");
    expect(xml).not.toMatch(/commentRangeStart/);
  });
});

describe("a template whose comments part uses another prefix", () => {
  it("takes the new comments under its own root, each declaring its namespace, under ids above its own", () => {
    const existing = `<?xml version="1.0" encoding="UTF-8"?>\n<ns0:comments xmlns:ns0="${W}"><ns0:comment ns0:id="4" ns0:author="Owner"><ns0:p><ns0:r><ns0:t>Kept.</ns0:t></ns0:r></ns0:p></ns0:comment></ns0:comments>`;
    const { result, xml, comments } = render(withComments(existing));
    expect(result.commentsSkipped).toBeUndefined();
    expect(wellFormedProblem(comments)).toBe("");
    expect(comments.startsWith(existing.slice(0, existing.lastIndexOf("</ns0:comments>")))).toBe(true);
    expect(comments.endsWith("</ns0:comments>")).toBe(true);
    const ids = [...comments.matchAll(/<w:comment xmlns:w="[^"]+" w:id="(\d+)"/g)].map((match) => Number(match[1]));
    expect(ids.length).toBeGreaterThan(0);
    expect(Math.min(...ids)).toBe(5);
    for (const id of ids) expect(xml).toContain(`<w:commentReference w:id="${id}"/>`);
  });

  it("takes them under a self-closing root too", () => {
    const { comments } = render(withComments(`<ns0:comments xmlns:ns0="${W}"/>`));
    expect(wellFormedProblem(comments)).toBe("");
    expect(comments).toMatch(/^<ns0:comments xmlns:ns0="[^"]+"><w:comment /);
  });
});

describe("a unit's citations in the template", () => {
  const citations = [{ sourceId: "XY-0001-protocol", locator: "XY-0001-protocol §3" }, { sourceId: "XY-0001-csr", locator: "Table 2" }];

  it("add nothing when every locator is in the text", () => {
    expect(citationsLine("Enrolled 40 (XY-0001-protocol §3; Table 2).", citations)).toBe("");
    expect(citationsLine("No citations.", [])).toBe("");
  });

  it("add one compact line when a locator is not in the text, written after the section's text", () => {
    const line = citationsLine("Enrolled 40 subjects.", citations);
    expect(line).toBe("Sources: XY-0001-protocol §3; XY-0001-csr Table 2");
    const parts = templateParts(CSR_BODY);
    const result = renderTemplateDocx(parts, mapTemplateParts(parts)!, [{ ...SECTIONS[0], sourcesLine: line }]);
    const xml = decoder.decode(unzipBounded(result.data)!["word/document.xml"]);
    expect(xml.indexOf("Sources: XY-0001-protocol §3; XY-0001-csr Table 2")).toBeGreaterThan(xml.indexOf("XY-0001 enrolled 40 subjects."));
  });
});

describe("a cut at an astral character", () => {
  it("never leaves half of a surrogate pair", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // The pair straddles the last unit before the ellipsis.
    const text = `${"a".repeat(8)}\u{1D400}tail`;
    for (let limit = 8; limit <= 12; limit += 1) {
      const cut = cutText(text, limit);
      expect(lone.test(cut), String(limit)).toBe(false);
      expect(cut.length).toBeLessThanOrEqual(limit);
    }
    const expectation = "Own.";
    const head = `${expectation}\n\nThe template's guidance for this section:\n`;
    const room = LIMITS.expectation - head.length;
    const guidance = `${"g".repeat(room - 2)}\u{1D400}${"h".repeat(50)}`;
    const written = withTemplateGuidance(expectation, guidance);
    expect(lone.test(written)).toBe(false);
    expect(written.length).toBeLessThanOrEqual(LIMITS.expectation);
  });
});

describe("a sub skill and a template", () => {
  const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
  const sub = () =>
    SkillRecord.parse({
      id: "sub",
      name: "Safety Writer",
      owner: "maya.patel@example.com",
      status: "published",
      version: "1.0",
      skill_type: "sub",
      document_type: "Safety section",
      description: "Writes one section.",
      files: [TEMPLATE, { ...TEMPLATE, id: "r1", name: "input.md", kind: "reference" }],
      sections: [{ name: "Safety", content: "List events." }, { name: "Listings", content: "List them." }],
    });

  beforeEach(() => forgetTemplateMaps());

  it("is never held by the outline mapping, and never pinned with a template", async () => {
    const objects = new MemoryObjectStore();
    await objects.writeBytes(documentFilePath("sub", TEMPLATE.name), templateDocx([heading(1, "Safety"), p("BodyText", "[x]"), heading(1, "Safety"), p("BodyText", "[y]")]), "application/octet-stream");
    const skill = sub();
    await templateMapOf(objects, skill.id, skill.files[0]);
    const outline = computeOutline(skill).items.find((item) => item.id === "outline")!;
    expect(outline.status).toBe("satisfied");
    expect(runGate(computeOutline(skill))?.item).not.toBe("outline");
    expect(await pinTemplate(objects, skill, new Date())).toBeUndefined();
  });
});
