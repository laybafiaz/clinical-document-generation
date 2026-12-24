// Offline demo text: picks the passages of a source that best match what a section asks for, so demo mode
// can draft grounded, cited content with no model. Pure functions, no I/O: used by the mock document adapter
// (lib/adapters/mock.ts) and the offline demo model (server/genai/demo.ts).

export interface SourceText {
  sourceId: string;
  text: string;
}

export interface Passage {
  sourceId: string;
  // Where the passage sits in its source: the page/section marker of the nearest heading when it has one.
  locator: string;
  text: string;
  score: number;
}

const STOPWORDS = new Set(
  (
    "a an and are as at be been by can do does for from has have how if in include includes including into is it its " +
    "may must no not of on or per should state states summarize summary that the their them then there these this " +
    "those to under use used using was were what when where which who will with within without would section " +
    "sections document provide describe report reported stated exactly appear appears given any all each other"
  ).split(" "),
);

const PAGE_MARKER = /\((p\.\s?\d+[^)]*)\)/i;
const MARKDOWN_HEADING = /^#{1,6}\s+(.+?)\s*$/;
// A plain-text heading as PDF text renders it: "1. Background", "2.3 Stability".
const PLAIN_HEADING = /^\s*(\d+(?:\.\d+)*\.?)\s+([A-Z][A-Za-z ,/&()-]{2,70})\s*$/;

export function terms(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((word) => word.length > 2 && !STOPWORDS.has(word))
        .map((word) => word.slice(0, 6)),
    ),
  ];
}

function locatorFor(heading: string): string {
  const marker = PAGE_MARKER.exec(heading);
  if (marker) return marker[1].replace(/\s+/g, " ");
  const plain = heading.replace(PAGE_MARKER, "").trim();
  return plain ? `§${plain.slice(0, 60)}` : "";
}

interface Block {
  text: string;
  heading: string;
  table: boolean;
}

// Paragraphs with the heading they sit under. Hard-wrapped PDF text is rejoined; tables of contents, signature
// blocks and other short fragments are dropped.
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  let heading = "";
  for (const chunk of text.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = chunk.split("\n").filter((line) => line.trim());
    if (!lines.length) continue;
    const first = lines[0].trim();
    const md = MARKDOWN_HEADING.exec(first);
    const plain = !md && lines.length === 1 ? PLAIN_HEADING.exec(first) : null;
    if (md || plain) {
      // A level-1 heading is the document's own title, not a section to cite.
      heading = md ? (first.startsWith("# ") ? "" : md[1]) : `${plain![1]} ${plain![2]}`;
      if (lines.length === 1) continue;
      lines.shift();
    }
    // The bundled sources open with a note on where they come from ("Source: ...", "Excerpt: ..."): not content.
    if (/^(Source|Excerpt|Note):/.test(lines[0].trim())) continue;
    const table = lines.every((line) => line.trim().startsWith("|"));
    const body = table ? lines.map((line) => line.trim()).join("\n") : lines.map((line) => line.trim()).join(" ").replace(/\s+/g, " ");
    if (!table && (body.length < 80 || /\.{6,}/.test(body) || !/[a-z]{3}/.test(body))) continue;
    out.push({ text: body, heading, table });
  }
  return out;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z(])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

// The sentences of a block that carry the query, in their order, up to a length a section paragraph can hold.
function trim(block: Block, wanted: string[], maxChars: number): string {
  if (block.table || block.text.length <= maxChars) return block.text;
  const picked: string[] = [];
  let length = 0;
  const all = sentences(block.text);
  const scored = all.map((sentence, index) => ({ index, hits: wanted.filter((term) => sentence.toLowerCase().includes(term)).length }));
  const best = scored.filter((item) => item.hits > 0).sort((a, b) => b.hits - a.hits || a.index - b.index);
  for (const item of best.length ? best : scored) {
    const sentence = all[item.index];
    if (length + sentence.length > maxChars && picked.length) break;
    picked.push(String(item.index).padStart(4, "0") + sentence);
    length += sentence.length;
  }
  return picked
    .sort()
    .map((entry) => entry.slice(4))
    .join(" ");
}

// The best-matching passages across the sources for a query, best first, at most `limit`.
export function bestPassages(query: string, sources: readonly SourceText[], limit = 3, maxChars = 650): Passage[] {
  const wanted = terms(query);
  if (!wanted.length) return [];
  const found: Passage[] = [];
  for (const source of sources) {
    for (const block of blocks(source.text)) {
      const body = block.text.toLowerCase();
      const head = block.heading.toLowerCase();
      let score = 0;
      for (const term of wanted) {
        if (body.includes(term)) score += 1;
        if (head.includes(term)) score += 2;
      }
      if (!score) continue;
      // Long blocks match more terms by chance; a mild length penalty keeps focused paragraphs ahead.
      const normalized = score / Math.sqrt(Math.max(1, body.length / 400));
      const locator = locatorFor(block.heading);
      found.push({
        sourceId: source.sourceId,
        locator: locator ? `${source.sourceId} ${locator}` : source.sourceId,
        text: trim(block, wanted, maxChars),
        score: normalized / wanted.length,
      });
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}
