// The template export's Word comments (server/render/comments.ts, templateDocx.ts instructionText "comment"): the
// template's guidance beside each section, a NEEDS_AUTHOR reason, the readers' comments with their replies, and a
// section placed by its confirmed anchor. Every written part is re-parsed. Synthetic templates only.
import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { REASON_TEXT } from "@/lib/decisions";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { GUIDANCE_AUTHOR, instructionMode, matchSections, REASON_AUTHOR, reasonText, renderTemplateDocx, type TemplateRenderOptions, type TemplateSection } from "@/server/render/templateDocx";
import { mapTemplateParts } from "@/server/render/templateMap";
import { wellFormedProblem } from "@/server/render/xml";
import { CSR, CSR_BODY, heading, p, templateParts } from "./templateFixtures";

const decoder = new TextDecoder();

const section = (sectionId: string, heading: string, status: TemplateSection["status"], contentMd: string, extra: Partial<TemplateSection> = {}): TemplateSection => ({
  sectionId,
  heading,
  status,
  contentMd,
  note: "",
  ...extra,
});

const SECTIONS: TemplateSection[] = [
  section("introduction", "Introduction", "FILLED_CITED", "The study XY-0001 enrolled 40 subjects (Report A §2)."),
  section("study-population", "Study Population", "NEEDS_AUTHOR", "[placeholder: awaiting age band]", { note: "Input 'age_band' was not provided." }),
  section("pharmacokinetics", "Pharmacokinetics", "FILLED_CITED", "Exposure rose with dose."),
];

function render(sections: TemplateSection[], options: TemplateRenderOptions, parts = templateParts(CSR_BODY)) {
  const map = mapTemplateParts(parts)!;
  const result = renderTemplateDocx(parts, map, sections, options);
  const written = unzipBounded(result.data)!;
  const text = (name: string) => (written[name] ? decoder.decode(written[name]) : "");
  return { parts, map, result, written, text, xml: text("word/document.xml"), comments: text("word/comments.xml") };
}

// Each w:comment's id and text, in order.
function commentsOf(xml: string): { id: string; author: string; text: string }[] {
  return [...xml.matchAll(/<w:comment\b[^>]*w:id="(\d+)"[^>]*w:author="([^"]*)"[^>]*>([\s\S]*?)<\/w:comment>/g)].map((match) => ({
    id: match[1],
    author: match[2],
    text: [...match[3].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("\n"),
  }));
}

// Every prefix a part uses is declared in it: a part well formed but with an undeclared prefix would not open.
function undeclaredPrefixes(xml: string): string[] {
  const used = new Set([...xml.matchAll(/<\/?([A-Za-z][\w.-]*):[A-Za-z]|\s([A-Za-z][\w.-]*):[A-Za-z][\w.-]*=/g)].map((match) => match[1] ?? match[2]).filter((prefix) => prefix !== "xmlns" && prefix !== "xml"));
  return [...used].filter((prefix) => !new RegExp(`xmlns:${prefix}=`).test(xml));
}

describe("the template's guidance as Word comments", () => {
  it("takes every instruction out of the text and shows it as a comment beside its section", () => {
    const { xml, comments, text } = render(SECTIONS, { instructionText: "comment" });
    expect(xml).not.toContain("Describe the background of the study");
    expect(xml).not.toContain("Guidance: list every adverse event");
    const guidance = commentsOf(comments).filter((comment) => comment.author === GUIDANCE_AUTHOR);
    expect(guidance.map((comment) => comment.text)).toEqual(
      expect.arrayContaining(["Describe the background of the study and its rationale.", "Guidance: list every adverse event by preferred term.", "Instructions: delete this page before issue."]),
    );
    // The package says the part is there: a relationship from the document and a content type.
    expect(text("word/_rels/document.xml.rels")).toMatch(/Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/comments" Target="comments\.xml"/);
    expect(text("[Content_Types].xml")).toContain('<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>');
  });

  it("anchors each comment once, on a paragraph the export wrote, never on a heading kept from the template", () => {
    const { xml, comments } = render(SECTIONS, { instructionText: "comment" });
    for (const { id } of commentsOf(comments)) {
      expect(xml.match(new RegExp(`<w:commentRangeStart w:id="${id}"/>`, "g")), id).toHaveLength(1);
      expect(xml.match(new RegExp(`<w:commentRangeEnd w:id="${id}"/>`, "g")), id).toHaveLength(1);
      expect(xml.match(new RegExp(`<w:commentReference w:id="${id}"/>`, "g")), id).toHaveLength(1);
    }
    for (const kept of [CSR.introduction, CSR.design, CSR.population, CSR.safety, CSR.conclusions, CSR.appendix]) expect(xml).toContain(kept);
    // The guidance sits beside the introduction's content, its first written paragraph.
    const introduction = xml.indexOf(CSR.introduction);
    const start = xml.indexOf("<w:commentRangeStart", introduction);
    expect(start).toBeGreaterThan(introduction);
    expect(start).toBeLessThan(xml.indexOf("The study XY-0001 enrolled"));
  });

  it("gives a heading no section matches an empty paragraph holding its guidance", () => {
    const { xml, comments } = render(SECTIONS, { instructionText: "comment" });
    const safety = commentsOf(comments).find((comment) => comment.text.startsWith("Guidance: list every adverse event"))!;
    const at = xml.indexOf(`<w:commentRangeStart w:id="${safety.id}"/>`);
    expect(at).toBeGreaterThan(xml.indexOf(CSR.safety));
    expect(at).toBeLessThan(xml.indexOf(CSR.conclusions));
  });

  it("writes a NEEDS_AUTHOR section's reason as a comment instead of a line, in comment mode only", () => {
    const reason = reasonText(SECTIONS[1]);
    expect(Object.values(REASON_TEXT)).toContain(reason);
    const commented = render(SECTIONS, { instructionText: "comment" });
    expect(commentsOf(commented.comments)).toContainEqual(expect.objectContaining({ author: REASON_AUTHOR, text: reason }));
    expect(commented.xml).not.toContain(reason);
    expect(commented.xml).toContain("[placeholder: awaiting age band]");
    const removed = render(SECTIONS, { instructionText: "remove" });
    expect(removed.xml).toContain(reason);
    expect(removed.written["word/comments.xml"]).toBeUndefined();
  });

  it("leaves the package as the template has it when there is nothing to comment", () => {
    const { parts, written } = render(SECTIONS, { instructionText: "remove" });
    expect(Object.keys(written).sort()).toEqual(Object.keys(parts).sort());
    for (const name of ["[Content_Types].xml", "word/_rels/document.xml.rels"]) expect(written[name]).toEqual(parts[name]);
  });

  it("writes parts that re-parse: well formed, every prefix declared, every relationship resolving", () => {
    const comments = [{ sectionId: "introduction", author: "Sarah Chen", body: "Please cite the protocol & its amendment <2>.", resolved: true, replies: [{ author: "Maya Patel", body: "Done." }] }];
    const { written, text } = render(SECTIONS, { instructionText: "comment", comments });
    for (const name of Object.keys(written).filter((part) => /\.(?:xml|rels)$/.test(part))) {
      expect(wellFormedProblem(text(name)), name).toBe("");
      expect(undeclaredPrefixes(text(name)), name).toEqual([]);
    }
    for (const match of text("word/_rels/document.xml.rels").matchAll(/Target="([^"]+)"/g)) expect(written[`word/${match[1]}`], match[1]).toBeDefined();
    expect(text("word/comments.xml")).toContain("Please cite the protocol &amp; its amendment &lt;2&gt;.");
  });
});

describe("the readers' comments in the template export", () => {
  const thread = { sectionId: "pharmacokinetics", author: "Sarah Chen", body: "Add the half-life.", resolved: false, replies: [{ author: "Maya Patel", body: "Added in the next run." }] };

  it("puts each thread beside its section, its replies linked to it in commentsExtended", () => {
    const { xml, comments, text } = render(SECTIONS, { instructionText: "remove", comments: [thread] });
    const [root, reply] = commentsOf(comments);
    expect(root).toMatchObject({ author: "Sarah Chen", text: "Add the half-life." });
    expect(reply).toMatchObject({ author: "Maya Patel", text: "Added in the next run." });
    // Under "Sections not in the template", beside the section's text.
    const at = xml.indexOf(`<w:commentRangeStart w:id="${root.id}"/>`);
    expect(at).toBeGreaterThan(xml.indexOf("Sections not in the template"));
    expect(at).toBeLessThan(xml.indexOf("Exposure rose with dose."));
    expect(xml).toContain(`<w:commentRangeStart w:id="${reply.id}"/>`);
    const extended = text("word/commentsExtended.xml");
    const paraIds = [...comments.matchAll(/w14:paraId="([0-9A-F]{8})"/g)].map((match) => match[1]);
    expect(extended).toContain(`w15:paraId="${paraIds[1]}" w15:paraIdParent="${paraIds[0]}" w15:done="0"/>`);
    expect(text("[Content_Types].xml")).toContain("commentsExtended+xml");
    expect(text("word/_rels/document.xml.rels")).toContain('Target="commentsExtended.xml"');
  });

  it("puts a comment on the whole document beside the first section written, and marks a resolved one done", () => {
    const { xml, comments, text } = render(SECTIONS, { instructionText: "remove", comments: [{ author: "Sarah Chen", body: "Reads well overall.", resolved: true }] });
    const [root] = commentsOf(comments);
    const at = xml.indexOf(`<w:commentRangeStart w:id="${root.id}"/>`);
    expect(at).toBeGreaterThan(xml.indexOf(CSR.introduction));
    expect(at).toBeLessThan(xml.indexOf(CSR.design));
    expect(text("word/commentsExtended.xml")).toMatch(/w15:done="1"/);
  });

  it("holds a whole-document comment at the end when no section is written", () => {
    const { xml, comments } = render([], { instructionText: "remove", comments: [{ author: "Sarah Chen", body: "Nothing generated yet." }] });
    const [root] = commentsOf(comments);
    expect(xml.indexOf(`<w:commentRangeStart w:id="${root.id}"/>`)).toBeGreaterThan(xml.indexOf(CSR.appendix));
  });

  it("appends to a comments part the template already has, under ids above its own", () => {
    const base = templateParts([...CSR_BODY]);
    const existing = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="7" w:author="Template owner"><w:p><w:r><w:t>Kept.</w:t></w:r></w:p></w:comment></w:comments>';
    const parts = {
      ...base,
      "word/comments.xml": strToU8(existing),
      "word/_rels/document.xml.rels": strToU8(decoder.decode(base["word/_rels/document.xml.rels"]).replace("</Relationships>", '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>')),
    };
    const { comments, text } = render(SECTIONS, { instructionText: "remove", comments: [thread] }, parts);
    expect(commentsOf(comments).map((comment) => comment.id)).toEqual(["7", "8", "9"]);
    expect(text("word/_rels/document.xml.rels").match(/relationships\/comments"/g)).toHaveLength(1);
    expect(wellFormedProblem(comments)).toBe("");
  });
});

describe("a section placed by its confirmed anchor", () => {
  const parts = templateParts(CSR_BODY);
  const map = mapTemplateParts(parts)!;

  it("goes under the heading the colleague confirmed, though its own heading names another", () => {
    const renamed = section("background", "Background", "FILLED_CITED", "Why the study was run.", { anchor: { index: 0, key: "introduction" } });
    const { byAnchor, unmatched } = matchSections(map.anchors, [renamed]);
    expect(byAnchor.get(0)).toBe(renamed);
    expect(unmatched).toEqual([]);
  });

  it("is written outside the template when the colleague placed it there, though its heading matches one", () => {
    const outside = section("safety", "Safety", "FILLED_CITED", "Kept apart.", { anchor: { index: null, key: "" } });
    const { byAnchor, unmatched } = matchSections(map.anchors, [outside]);
    expect([...byAnchor.values()]).toEqual([]);
    expect(unmatched).toEqual([outside]);
  });

  it("falls back to its heading when the anchor no longer names a heading of the template", () => {
    const stale = section("safety", "Safety", "FILLED_CITED", "Matched by name.", { anchor: { index: 0, key: "no-such-heading" } });
    const { byAnchor } = matchSections(map.anchors, [stale]);
    expect(map.anchors[[...byAnchor.keys()][0]].key).toBe("safety");
  });

  it("takes its heading before a section that only matches it by name", () => {
    const confirmed = section("background", "Background", "FILLED_CITED", "", { anchor: { index: 0, key: "introduction" } });
    const byName = section("introduction", "Introduction", "FILLED_CITED", "");
    const { byAnchor, unmatched } = matchSections(map.anchors, [byName, confirmed]);
    expect(byAnchor.get(0)).toBe(confirmed);
    expect(unmatched).toEqual([byName]);
  });
});

describe("the default for the template's instruction text", () => {
  it("is a comment on a test document and removed from a real one, unless the owner set it", () => {
    expect(instructionMode(undefined, "test")).toBe("comment");
    expect(instructionMode("", "real")).toBe("remove");
    expect(instructionMode("keep", "real")).toBe("keep");
    expect(instructionMode("remove", "test")).toBe("remove");
    expect(instructionMode("sideways", "test")).toBe("comment");
  });

  it("keeps guidance under a heading of an instruction-only template as a comment, the heading untouched", () => {
    const body = [heading(1, "Summary"), p("BodyText", "Instruction: summarise the study in one paragraph.")];
    const { xml, comments } = render([section("summary", "Summary", "FILLED_CITED", "XY-0001 met its endpoint.")], { instructionText: "comment" }, templateParts(body));
    expect(commentsOf(comments).map((comment) => comment.text)).toEqual(["Instruction: summarise the study in one paragraph."]);
    expect(xml).toContain(heading(1, "Summary"));
    expect(xml).not.toContain("Instruction: summarise");
  });
});
