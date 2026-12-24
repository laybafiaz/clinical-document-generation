import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapTemplateParts, TEMPLATE_MAP_VERSION } from "@/server/render/templateMap";
import { CSR_BODY, heading, inlineControl, p, placeholderControl, run, table, templateParts } from "./templateFixtures";

// The template map of each synthetic body below, dumped from the reader before it was made a single pass
// (templateMapParity.json); the map must stay identical to it. Run with TEMPLATE_PARITY_WRITE=1 to dump it again.
const FIXTURE = join(__dirname, "templateMapParity.json");

const mixedRuns =
  `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Italic </w:t></w:r><w:r><w:rPr><w:color w:val="0070C0"/></w:rPr><w:t>blue</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t> hidden</w:t></w:r></w:p>` +
  `<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Marked</w:t></w:r><w:r><w:t>plain tail</w:t></w:r></w:p>` +
  `<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t><w:cr/><w:t>D &amp; E</w:t></w:r></w:p>` +
  `<w:p><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Styled run text</w:t></w:r></w:p>` +
  `<w:p><w:pPr><w:pStyle w:val="Guidance"/></w:pPr><w:r><w:t>Guidance styled paragraph of some length to read as prose or instruction</w:t></w:r></w:p>`;

const controls =
  `<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>Before </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent><w:r><w:t>inside</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t> after</w:t></w:r></w:p>` +
  `<w:p><w:sdt><w:sdtPr><w:id w:val="8"/><w:dataBinding w:xpath="/a"/></w:sdtPr><w:sdtContent><w:r><w:t>bound</w:t></w:r></w:sdtContent></w:sdt></w:p>` +
  `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${heading(1, "Heading in a control")}</w:sdtContent></w:sdt>` +
  `<w:sdt><w:sdtPr><w:id w:val="10"/></w:sdtPr><w:sdtContent>${p(null, "Filled control text")}</w:sdtContent></w:sdt>` +
  `<w:sdt><w:sdtPr><w:id w:val="11"/><w:docPartObj/></w:sdtPr><w:sdtContent>${p(null, "Contents")}</w:sdtContent></w:sdt>`;

const structural =
  `<w:p><w:r><w:drawing><wp:inline xmlns:wp="x"/></w:drawing></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>Field</w:t></w:r></w:p><w:p/><w:p><w:bookmarkStart w:id="1" w:name="b"/><w:bookmarkEnd w:id="1"/></w:p>` +
  `<w:p><w:r><w:t xml:space="preserve">   </w:t></w:r></w:p><w:p><w:r><w:t>"Quoted fixed wording" must stay as written in every report.</w:t></w:r></w:p>`;

const BODIES: Record<string, string[]> = {
  csr: CSR_BODY,
  mixedRuns: [heading(1, "Intro"), mixedRuns],
  controls: [heading(1, "Controls"), controls, placeholderControl("Pick"), inlineControl("Type here")],
  structural: [p("Title", "Cover"), structural, heading(1, "First"), structural, heading(2, "Second"), table([["a", "b"], ["c", "d"]])],
  numbered: [p(null, "1. Typed heading", "", '<w:outlineLvl w:val="0"/>'), p("ListBullet", "A bullet"), p("ListNumber", "A number"), p("Caption", "Table 1. Caption"), run("stray run text")],
};

function dumpAll(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, body] of Object.entries(BODIES)) out[name] = mapTemplateParts(templateParts(body));
  return out;
}

describe("the template map of the synthetic templates", () => {
  it("is the map the reader gave before it read each paragraph in one pass", () => {
    const actual = JSON.parse(JSON.stringify(dumpAll()));
    if (process.env.TEMPLATE_PARITY_WRITE || !existsSync(FIXTURE)) writeFileSync(FIXTURE, JSON.stringify(actual, null, 1));
    // The version is the cache's, not the reader's: it moves when a map's text can change (version 2: <w:t/>).
    const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, { version: number }>;
    for (const entry of Object.values(expected)) entry.version = TEMPLATE_MAP_VERSION;
    expect(actual).toEqual(expected);
    for (const name of Object.keys(BODIES)) expect(actual[name]).not.toBeNull();
  });
});
