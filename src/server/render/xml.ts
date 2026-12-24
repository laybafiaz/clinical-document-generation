// The little XML a Word template needs here: a scanner that walks the tags of a part with their positions, the
// top-level children of an element, attribute reads, escaping, and a well-formedness check. WordprocessingML is
// plain XML (no DTD, no entities beyond the five predefined ones), so a strict scanner is enough and no parser
// dependency is added. Positions are string offsets into the part's text, so a block can be copied byte for byte.

export interface Tag {
  kind: "open" | "close" | "empty";
  name: string;
  // The tag's own span in the text: from "<" to just after ">".
  start: number;
  end: number;
}

// One element: its name and its span, from its opening "<" to just after its closing ">".
export interface Element {
  name: string;
  start: number;
  end: number;
}

const NAME = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const ATTRIBUTE = `\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*')`;
// At a "<" that opens none of the three below: a tag with well-formed attributes.
const MARKUP = new RegExp(`<(/?)(${NAME})((?:${ATTRIBUTE})*)\\s*(/?)>`, "y");
// The three kinds of markup that are not tags, each read to its closer with indexOf: where it opens and where it closes.
const NOT_TAGS: readonly [string, string][] = [
  ["<!--", "-->"],
  ["<?", "?>"],
  ["<![CDATA[", "]]>"],
];
const ENTITY = /&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/y;

export class XmlError extends Error {}

// Searched within [from, to) only: an unbounded search for the next "&" runs to the end of the part when there is none,
// which made walking every tag of a large part quadratic.
function checkText(xml: string, from: number, to: number): void {
  const span = xml.slice(from, to);
  for (let found = span.indexOf("&"); found !== -1; found = span.indexOf("&", found + 1)) {
    ENTITY.lastIndex = from + found;
    if (!ENTITY.test(xml)) throw new XmlError(`stray "&" at ${from + found}`);
  }
}

const isNameStart = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
const isNameChar = (code: number): boolean => isNameStart(code) || (code >= 48 && code <= 57) || code === 46 || code === 45;

// A tag with a name and nothing else (<w:t>, </w:t>, <w:tab/>), the commonest by far, read without the attribute
// pattern; null when the tag is anything else, which readTag then reads in full.
function plainTag(xml: string, at: number): Tag | null {
  let i = at + 1;
  const closing = xml.charCodeAt(i) === 47;
  if (closing) i += 1;
  const from = i;
  let colon = false;
  if (!isNameStart(xml.charCodeAt(i))) return null;
  for (i += 1; ; i += 1) {
    const code = xml.charCodeAt(i);
    if (isNameChar(code)) continue;
    if (code === 58 && !colon && isNameStart(xml.charCodeAt(i + 1))) {
      colon = true;
      continue;
    }
    break;
  }
  const name = xml.slice(from, i);
  const code = xml.charCodeAt(i);
  if (code === 62) return { kind: closing ? "close" : "open", name, start: at, end: i + 1 };
  if (code === 47 && !closing && xml.charCodeAt(i + 1) === 62) return { kind: "empty", name, start: at, end: i + 2 };
  return null;
}

function readTag(xml: string, at: number): Tag | null {
  const plain = plainTag(xml, at);
  if (plain) {
    MARKUP.lastIndex = plain.end;
    return plain;
  }
  for (const [open, close] of NOT_TAGS) {
    if (!xml.startsWith(open, at)) continue;
    const end = xml.indexOf(close, at + open.length);
    if (end === -1) throw new XmlError(`malformed markup at ${at}`);
    MARKUP.lastIndex = end + close.length;
    return null;
  }
  MARKUP.lastIndex = at;
  const match = MARKUP.exec(xml);
  if (!match) throw new XmlError(`malformed markup at ${at}`);
  const end = at + match[0].length;
  if (!match[2]) return null; // comment, processing instruction or CDATA
  if (match[1] && (match[3] || match[4])) throw new XmlError(`malformed closing tag at ${at}`);
  checkText(xml, at, end);
  const kind = match[1] ? "close" : match[4] ? "empty" : "open";
  return { kind, name: match[2], start: at, end };
}

// Every tag of `xml` from `from` to `to`, in order. Throws XmlError on markup that is not well formed; text between
// tags is checked for stray "&" and must hold no "<".
export function* tags(xml: string, from = 0, to = xml.length): Generator<Tag> {
  let at = from;
  while (at < to) {
    const next = xml.indexOf("<", at);
    const stop = next === -1 || next >= to ? to : next;
    if (stop > at) {
      checkText(xml, at, stop);
      if (xml.slice(at, stop).includes("]]>")) throw new XmlError(`"]]>" in text at ${at}`);
    }
    if (stop === to) return;
    const tag = readTag(xml, stop);
    at = MARKUP.lastIndex;
    if (tag) yield tag;
  }
}

// Text outside the root element, less the declaration, processing instructions and comments allowed there. Each is cut
// from its opener to the first closer after it; an opener with no closer is text, and none after it can close either.
function outside(text: string): string {
  if (text.indexOf("<") === -1) return text.trim();
  let out = "";
  let at = 0;
  for (;;) {
    let start = -1;
    let end = -1;
    for (const [open, close] of [["<?", "?>"], ["<!--", "-->"]]) {
      const from = text.indexOf(open, at);
      const to = from === -1 ? -1 : text.indexOf(close, from + open.length);
      if (to !== -1 && (start === -1 || from < start)) {
        start = from;
        end = to + close.length;
      }
    }
    if (start === -1) return (out + text.slice(at)).trim();
    out += text.slice(at, start);
    at = end;
  }
}

// Walks the tags in order, keeping the open elements; throws XmlError at the first that breaks nesting.
function nesting(xml: string, list: Iterable<Tag>): { roots: number; last: number } {
  const open: string[] = [];
  let roots = 0;
  let last = 0;
  for (const tag of list) {
    if (!open.length && outside(xml.slice(last, tag.start))) throw new XmlError(`text outside the root element at ${last}`);
    if (tag.kind === "close" && open.pop() !== tag.name) throw new XmlError(`</${tag.name}> closes nothing open at ${tag.start}`);
    if (tag.kind !== "close" && !open.length) roots += 1;
    if (tag.kind === "open") open.push(tag.name);
    last = tag.end;
  }
  if (open.length) throw new XmlError(`<${open.at(-1)}> is never closed`);
  return { roots, last };
}

// Whether `xml` is one well-formed XML document: an optional declaration, one root element, every tag closed in
// order, attributes quoted, and only the predefined entities. Returns the problem, or "" when there is none.
// `list` is the tags of `xml` when the caller has read them already (tagList).
export function wellFormedProblem(xml: string, list?: readonly Tag[]): string {
  try {
    const { roots, last } = nesting(xml, list ?? tags(xml));
    if (roots !== 1) return `${roots} root elements`;
    return outside(xml.slice(last)) ? "text after the root element" : "";
  } catch (error) {
    return error instanceof XmlError ? error.message : String(error);
  }
}

export const wellFormed = (xml: string): boolean => wellFormedProblem(xml) === "";

// How a tag changes the depth of the elements open around it.
const DEPTH: Record<Tag["kind"], number> = { open: 1, close: -1, empty: 0 };

// Every tag of `xml`, read once, or null when the markup is not well formed (a caller that walks the same part three
// times, as the template map does, passes this list to each walk instead of reading the part three times).
export function tagList(xml: string): Tag[] | null {
  try {
    return [...tags(xml)];
  } catch (error) {
    if (error instanceof XmlError) return null;
    throw error;
  }
}

// The tags of `list` that lie within [from, to).
const within = (list: readonly Tag[], from: number, to: number): Tag[] => list.filter((tag) => tag.start >= from && tag.end <= to);

// The element children of the element whose content runs from `from` to `to`, each with its span. Comments and
// text between them are skipped.
export function children(xml: string, from: number, to: number, list?: readonly Tag[]): Element[] {
  const found: Element[] = [];
  let depth = 0;
  let first: Tag | null = null;
  for (const tag of list ? within(list, from, to) : tags(xml, from, to)) {
    if (depth === 0) first = tag;
    depth += DEPTH[tag.kind];
    if (depth === 0 && first) found.push({ name: first.name, start: first.start, end: tag.end });
  }
  return found;
}

// The first element named `name` anywhere in `xml` (from `from`), or null. Elements of the same name nested inside
// it are counted, so its span ends at its own closing tag.
export function findElement(xml: string, name: string, from = 0, list?: readonly Tag[]): Element | null {
  let depth = 0;
  let start = -1;
  for (const tag of list ? within(list, from, xml.length) : tags(xml, from)) {
    if (tag.name !== name || (start === -1 && tag.kind === "close")) continue;
    if (start === -1) start = tag.start;
    depth += DEPTH[tag.kind];
    if (depth === 0) return { name, start, end: tag.end };
  }
  return null;
}

// Where an element's content starts and ends (after its opening tag, before its closing tag); empty for <x/>.
export function contentSpan(xml: string, element: Element): { from: number; to: number } {
  const open = xml.indexOf(">", element.start) + 1;
  if (xml[open - 2] === "/") return { from: open, to: open };
  return { from: open, to: xml.lastIndexOf("<", element.end - 1) };
}

// An attribute of the first tag in `tag` (a tag or an element's text), unescaped; null when absent.
export function attribute(tag: string, name: string): string | null {
  const head = tag.slice(0, tag.indexOf(">") + 1);
  const match = new RegExp(`\\s${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(head);
  return match ? unescapeText(match[1] ?? match[2] ?? "") : null;
}

// A character reference past U+10FFFF names no character: it is left as written, not thrown on.
const reference = (match: string, code: number): string => (code <= 0x10ffff ? String.fromCodePoint(code) : match);

export function unescapeText(text: string): string {
  if (!text.includes("&")) return text;
  return text
    .replace(/&#x([0-9A-Fa-f]+);/g, (m, hex: string) => reference(m, parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (m, dec: string) => reference(m, Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Characters XML 1.0 does not allow anywhere, even escaped: the C0 controls other than tab, newline and return,
// lone surrogates, and U+FFFE and U+FFFF. Dropped from any text written.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// Text as element content or an attribute value.
export function escapeXml(text: string): string {
  return text
    .replace(NOT_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
