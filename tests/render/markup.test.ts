import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { renderDocumentDocx } from "@/lib/render/documentDocx";
import { renderUnitBodyHtml } from "@/lib/render/documentHtml";
import { CONDUCT_LAYERS } from "@/server/conduct/layers.generated";
import { END, htmlPieces, htmlText, isLineBreak, scriptHtml, scriptParts, SUB, SUP, tableTextSize, texText, tidyMarkup } from "@/lib/render/markup";
import { pageHtml, pageSections } from "@/lib/render/testDocument";
import type { DocumentMeta, Skill, Unit } from "@/lib/types";

// Synthetic text shaped like what a drafter emits: TeX math, inline HTML and a wide table.
const PROSE =
  "Exposure ($\\text{AUC}_{24}$) rose with dose; $C_{\\max}$ was reached at 2 h. " +
  "Permeability was $8.45 \\times 10^{-6}\\text{ cm/sec}$ and the ratio $\\text{C}_{\\text{b}}/\\text{C}_{\\text{p}}$ was 0.9 " +
  "in $50\\,\\mu\\text{L}$ of plasma. Radiolabel: $[^{14}\\text{C}]\\text{-Compound}$, $\\log D_{7.4} = 1.2$, at $37^{\\circ}\\text{C}$.";
const SPAN = 'See <span style="color:blue">Study 000001</span> for details.';
const WIDE = [
  "| Species | Dose ($\\text{mg/kg}$) | $C_{\\max}$ | $T_{\\max}$ | $\\text{AUC}_{24}$ | $t_{1/2}$ | Study |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  '| Rat | 10 | 1.2 | 2 | 8.4 | 3.1 | <span style="color:blue">Study 000001</span> |',
].join("\n");

const plain = (text: string) => scriptParts(text).map((part) => part.text).join("");

describe("texText", () => {
  it("reads TeX math as plain text with marked scripts", () => {
    expect(texText("\\text{AUC}_{24}")).toBe(`AUC${SUB}24${END}`);
    expect(texText("C_{\\max}")).toBe(`C${SUB}max${END}`);
    expect(texText("8.45 \\times 10^{-6}\\text{ cm/sec}")).toBe(`8.45 × 10${SUP}-6${END} cm/sec`);
    expect(texText("50\\,\\mu\\text{L}")).toBe("50 μL");
    expect(texText("[^{14}\\text{C}]\\text{-Compound}")).toBe(`[${SUP}14${END}C]-Compound`);
    expect(texText("37^{\\circ}\\text{C}")).toBe("37°C");
    expect(texText("\\frac{a}{b} \\geq 2")).toBe("a/b ≥ 2");
  });

  it("flattens a script inside a script", () => {
    expect(texText("x^{a_{1}}")).toBe(`x${SUP}a1${END}`);
  });
});

describe("tidyMarkup", () => {
  it("leaves no TeX, and nothing markdown would take for emphasis", () => {
    const out = tidyMarkup(PROSE);
    expect(out).not.toMatch(/\$|\\text|\\times|\\mu|_\{|\^\{/);
    expect(plain(out)).toContain("Cb/Cp was 0.9");
    expect(plain(out)).toContain("50 μL");
    expect(pageHtml(PROSE)).not.toMatch(/<em>/);
  });

  it("keeps a dollar amount that is not TeX", () => {
    expect(tidyMarkup("It cost $5 to $10 per vial, or $20.")).toBe("It cost $5 to $10 per vial, or $20.");
  });

  it("drops formatting tags and keeps their text", () => {
    expect(tidyMarkup(SPAN)).toBe("See Study 000001 for details.");
    expect(tidyMarkup("<b>Bold</b> and <i>it</i>")).toBe("**Bold** and *it*");
    expect(plain(tidyMarkup("H<sub>2</sub>O"))).toBe("H2O");
  });

  it("treats entity-encoded tags like written ones, and only the formatting tags", () => {
    expect(tidyMarkup("&lt;b&gt;Bold&lt;/b&gt; and &lt;span style=&quot;color:blue&quot;&gt;x&lt;/span&gt;")).toBe("**Bold** and x");
    expect(plain(tidyMarkup("10&lt;sup&gt;-6&lt;/sup&gt;"))).toBe("10-6");
    expect(tidyMarkup("a &lt; b &amp;lt;script&amp;gt;")).toBe("a &lt; b &amp;lt;script&amp;gt;");
  });

  it("removes marks it did not place", () => {
    expect(tidyMarkup(`a${SUB}b${END}`)).toBe("ab");
  });

  it("converts display math and \\( \\) spans", () => {
    expect(plain(tidyMarkup("$$\\text{CL} = \\frac{D}{\\text{AUC}}$$"))).toBe("CL = D/AUC");
    expect(plain(tidyMarkup("as \\(V_{ss}\\) shows"))).toBe("as Vss shows");
  });
});

describe("html helpers", () => {
  it("scriptHtml makes marks sub and sup", () => {
    expect(scriptHtml(`AUC${SUB}24${END} 10${SUP}-6${END}`)).toBe("AUC<sub>24</sub> 10<sup>-6</sup>");
  });

  it("htmlText keeps line breaks and drops other tags", () => {
    expect(htmlText("<div>a<br>b</div>")).toBe("a\nb");
    expect(htmlText('a<br class="x">b<BR />c')).toBe("a\nb\nc");
    expect(isLineBreak(' <br style="clear:both"> ')).toBe(true);
    expect(isLineBreak("<b>")).toBe(false);
    expect(htmlText("<p>a & b</p><br/>c", (text) => text.replace(/&/g, "&amp;"))).toBe("a &amp; b<br>c");
  });

  it("htmlText leaves a note where the model drew or embedded an image, never an empty space", () => {
    expect(htmlText('<svg width="400"><rect/><text>Mean AUC</text></svg>')).toBe("[Figure not rendered]");
    expect(htmlText('a <img src="chart.png" onerror="x()"> b')).toBe("a [Figure not rendered] b");
    expect(htmlText("<canvas id=c>fallback</canvas>")).toBe("[Figure not rendered]");
    expect(htmlText("<figure><figcaption>Figure 2. Exposure</figcaption></figure>")).toBe("Figure 2. Exposure");
    expect(htmlText("<figure></figure>")).toBe("[Figure not rendered]");
    // An unclosed drawing tag, as marked splits inline HTML: the note, and the closing tag goes.
    expect(htmlText("<svg viewBox='0 0 1 1'>")).toBe("[Figure not rendered]");
    expect(htmlText("</svg>")).toBe("");
    expect(htmlText("<div>kept</div>")).toBe("kept");
    const escaped = htmlText('<img src="x" title="a&b">&', (text) => text.replace(/&/g, "&amp;"));
    expect(escaped).toBe("<em>[Figure not rendered]</em>&amp;");
    expect(htmlPieces("x <img src=y> z")).toEqual([{ text: "x " }, { text: "[Figure not rendered]", note: true }, { text: " z" }]);
  });

  it("the page shows the note for a drawn image, block or inline, with no attribute of it", () => {
    const html = pageHtml('Before\n\n<svg onload="alert(1)"><circle r="4"/></svg>\n\nInline <img src="https://example.test/a.png"> here.');
    expect(html).toContain("<em>[Figure not rendered]</em>");
    expect(html).not.toMatch(/<svg|<img|onload|example\.test/);
    expect(html).toContain("Inline <em>[Figure not rendered]</em> here.");
  });

  it("tableTextSize shrinks wide tables", () => {
    expect(tableTextSize(3, 22)).toBe(22);
    expect(tableTextSize(5, 22)).toBe(18);
    expect(tableTextSize(7, 22)).toBe(16);
  });
});

describe("test document prompt", () => {
  it("names the TeX command literally, not as a tab", () => {
    // The rule now lives in the test writer's conduct layer (server/conduct/layers/test-writer.md).
    expect(CONDUCT_LAYERS["test-writer"].text).toMatch(/never use LaTeX or HTML tags/i);
  });
});

describe("test document page view", () => {
  it("renders math as sub and sup, and no span text", () => {
    const html = pageHtml(`## Results\n\n${PROSE}\n\n${SPAN}\n\n${WIDE}`);
    expect(html).toContain("AUC<sub>24</sub>");
    expect(html).toContain("10<sup>-6</sup>");
    expect(html).not.toContain("span");
    expect(html).not.toContain("$");
    expect(html.match(/<th>/g)).toHaveLength(7);
  });

  it("names a section by its plain heading", () => {
    expect(pageSections("## $\\text{AUC}_{24}$ by dose\n\ntext")[0]!.section).toBe("AUC24 by dose");
  });
});

describe("document export", () => {
  const doc = { id: "doc-1", skillId: "s", skillRev: "1", sourceIds: [], modelId: "gemini-3.1-flash-lite", createdAt: "2026-10-08T00:00:00Z" } as DocumentMeta;
  const skill = { id: "s", version: "1", title: "Skill", sections: [{ id: "a", title: "A" }], raw: "" } as unknown as Skill;
  const unit = {
    id: "doc-1:a", docId: "doc-1", sectionId: "a", heading: "A", contentMd: `${PROSE}\n\n${SPAN}\n\n${WIDE}`,
    citations: [], confidence: 1, status: "FILLED_CITED", modelId: "m", skillRev: "1", version: 1, updatedAt: "2026-10-08T00:00:00Z",
  } as Unit;

  it("writes Word scripts, a fixed table layout, and no raw markup", async () => {
    const zip = await JSZip.loadAsync(await renderDocumentDocx({ doc, skill, units: [unit], attestation: null }));
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain('w:vertAlign w:val="subscript"');
    expect(xml).toContain('w:vertAlign w:val="superscript"');
    expect(xml).toContain('w:tblLayout w:type="fixed"');
    expect(xml).not.toMatch(/\\text|&lt;span|\$\\/);
    expect(xml).toContain("Study 000001");
  });

  it("renders the unit body without raw markup", () => {
    const html = renderUnitBodyHtml(unit);
    expect(html).toContain("<sub>24</sub>");
    expect(html).not.toMatch(/\\text|span|\$/);
  });
});
