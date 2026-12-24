// Linear scans over WordprocessingML paragraphs. A lazy regex over a part that opens many paragraphs and closes none
// re-reads the rest of the part from every opener (quadratic); these use indexOf and never read a byte twice.

// The start of the next paragraph element at or after `from` (<w:p> or <w:p ...>, never <w:pPr>), or -1.
export function nextParagraph(xml: string, from: number): number {
  for (let at = xml.indexOf("<w:p", from); at !== -1; at = xml.indexOf("<w:p", at + 4)) {
    const next = xml[at + 4];
    if (next === ">" || next === " " || next === "/" || next === "\n" || next === "\t" || next === "\r") return at;
  }
  return -1;
}

// The paragraphs of one part, each to its closing tag, found in one pass: a paragraph that never closes ends the scan.
// Linear in the part's size, whatever its shape.
export function paragraphsOf(xml: string): string[] {
  const found: string[] = [];
  let at = nextParagraph(xml, 0);
  while (at !== -1) {
    const end = xml.indexOf("</w:p>", at);
    if (end === -1) break;
    found.push(xml.slice(at, end + 6));
    at = nextParagraph(xml, end + 6);
  }
  return found;
}

// The start of the next element called `name` at or after `from` (`<name>`, `<name ...>` or `<name/>`, never a longer
// name such as <w:pPr> for w:p), or -1.
export function nextElement(xml: string, from: number, name: string): number {
  const open = `<${name}`;
  for (let at = xml.indexOf(open, from); at !== -1; at = xml.indexOf(open, at + open.length)) {
    const next = xml[at + open.length];
    if (next === ">" || next === " " || next === "/" || next === "\n" || next === "\t" || next === "\r") return at;
  }
  return -1;
}

// One element found by scanElements: where it starts, its whole text, what follows its name inside the tag, and what it
// holds.
export interface WordElement {
  name: string;
  start: number;
  whole: string;
  attrs: string;
  inner: string;
}

// The elements called any of `names`, in document order, each to its first closing tag and none inside another found
// one; a self-closing tag is an empty element. An opener with no closing tag after it is skipped, as a lazy
// `<name\b[^>]*>[\s\S]*?</name>` skipped it. Names in `selfClosingOnly` count only as a self-closing tag (<w:tab/>).
// One forward pass: the next opener of each name and whether a closing tag is left are remembered, never searched for
// again, so a part that opens thousands of elements and closes none costs no more than one that closes them all.
export function scanElements(xml: string, names: readonly string[], selfClosingOnly: readonly string[] = []): WordElement[] {
  const found: WordElement[] = [];
  const next = names.map(() => -2);
  const closes = names.map(() => true);
  let at = 0;
  for (;;) {
    let which = -1;
    for (let index = 0; index < names.length; index += 1) {
      if (next[index] !== -1 && next[index] < at) next[index] = nextElement(xml, at, names[index]);
      if (next[index] !== -1 && (which === -1 || next[index] < next[which])) which = index;
    }
    if (which === -1) break;
    const name = names[which];
    const start = next[which];
    const tagEnd = xml.indexOf(">", start);
    if (tagEnd === -1) break;
    const attrs = xml.slice(start + name.length + 1, tagEnd);
    at = tagEnd + 1;
    if (xml[tagEnd - 1] === "/") {
      found.push({ name, start, whole: xml.slice(start, at), attrs, inner: "" });
      continue;
    }
    if (selfClosingOnly.includes(name) || !closes[which]) continue;
    const close = `</${name}>`;
    const end = xml.indexOf(close, at);
    if (end === -1) {
      closes[which] = false;
      continue;
    }
    found.push({ name, start, whole: xml.slice(start, end + close.length), attrs, inner: xml.slice(at, end) });
    at = end + close.length;
  }
  return found;
}

// The elements called `name` (scanElements).
export const elementsOf = (xml: string, name: string): WordElement[] => scanElements(xml, [name]);

// The text each start tag called `name` holds after the name (its attributes, and a closing "/" when it has one), in
// order. A tag is read to its own ">" with indexOf; one with no ">" after it is not a tag, and neither is any later one.
export function tagsOf(xml: string, name: string): string[] {
  const found: string[] = [];
  let at = nextElement(xml, 0, name);
  while (at !== -1) {
    const end = xml.indexOf(">", at);
    if (end === -1) break;
    found.push(xml.slice(at + name.length + 1, end));
    at = nextElement(xml, end + 1, name);
  }
  return found;
}

// What the first element called `name` holds, a self-closing one aside ("" when there is none).
export const innerOf = (xml: string, name: string): string => elementsOf(xml, name).find((item) => !item.whole.endsWith("/>"))?.inner ?? "";
