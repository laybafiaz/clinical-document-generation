// Word comments for a document written from a template (templateDocx.ts): the template's guidance beside the
// content, the reason a section was left for an author, and the testers' own comments with their replies, as the
// browser export writes them (lib/render/testDocument.ts wordComments).
//
// A comment is three things in the package:
//   - its text, a w:comment in word/comments.xml (related from the document, with a content type override);
//   - its place, a commentRangeStart and commentRangeEnd around a paragraph's runs and a run with its
//     commentReference, in word/document.xml;
//   - for a reply or a resolved thread only, a w15:commentEx in word/commentsExtended.xml naming the paragraph of its
//     parent (w15:paraIdParent) or marking it done.
// A template that already has comments keeps them: new comments are appended to its comments part under ids above
// the ones it and the document use, and to its commentsExtended part when it has one, whatever prefix their roots
// use. A template whose comments part cannot be read takes no comments at all (commentsProblem), so no reference is
// ever left without its comment.
import { RELATIONSHIP_TYPES, targetPart, type WordPackage } from "./package";
import { attribute, escapeXml, tags, wellFormedProblem } from "./xml";

export interface WordComment {
  author: string;
  // The comment's text; each line is a paragraph of the comment.
  text: string;
  // A reply: the id of the comment it answers.
  parent?: number;
  // A resolved thread.
  done?: boolean;
}

interface Stored extends WordComment {
  id: number;
  paraId: string;
}

const DOCUMENT = "word/document.xml";
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml";
const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const COMMENTS_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
const EXTENDED_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml";
const EXTENDED_RELATIONSHIP = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";
// A comment's text is held to this many characters; a longer one ends with an ellipsis.
export const MAX_COMMENT_CHARS = 8_000;
// Paragraph ids are 31-bit hexadecimal (below 0x80000000); the export's own start well above what Word assigns to
// small documents and skip any the template already uses.
const FIRST_PARA_ID = 0x1d0c0001;

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase())
    .join("")
    .slice(0, 3);
}

// Text cut to `limit` UTF-16 units with an ellipsis, never between the two halves of a surrogate pair.
export function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = Math.max(0, limit - 1);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

const clipped = (text: string): string => cutText(text, MAX_COMMENT_CHARS);

// The comments part related from the document, if the template has one.
function relatedPart(pkg: WordPackage, type: string): string | null {
  const found = pkg.relationships(DOCUMENT).find((item) => item.type === type);
  if (!found) return null;
  const part = targetPart(DOCUMENT, found.target);
  return pkg.has(part) ? part : null;
}

interface Root {
  // The root's qualified name as the part writes it ("w:comments", "ns0:comments").
  name: string;
  selfClosing: boolean;
}

// A part's root element when the part is well formed and its root is `local` in namespace `ns`, whatever prefix it
// uses; null otherwise.
function rootOf(xml: string, local: string, ns: string): Root | null {
  if (wellFormedProblem(xml)) return null;
  const tag = tags(xml).next().value;
  if (!tag) return null;
  const [prefix, name] = tag.name.includes(":") ? tag.name.split(":") : ["", tag.name];
  const text = xml.slice(tag.start, tag.end);
  if (name !== local || attribute(text, prefix ? `xmlns:${prefix}` : "xmlns") !== ns) return null;
  return { name: tag.name, selfClosing: tag.kind === "empty" };
}

// The part with `entries` appended inside its root.
function appended(xml: string, root: Root, entries: string): string {
  if (root.selfClosing) return xml.replace(new RegExp(`<${root.name}\\b([^>]*?)\\s*/>`), `<${root.name}$1>${entries}</${root.name}>`);
  const at = xml.lastIndexOf(`</${root.name}>`);
  return `${xml.slice(0, at)}${entries}${xml.slice(at)}`;
}

// Why the template's own comments parts cannot take more comments, or "" when they can (or it has none): a part
// that is not well formed, or whose root is not the comments element of its namespace.
export function commentsProblem(pkg: WordPackage): string {
  const comments = relatedPart(pkg, RELATIONSHIP_TYPES.comments);
  if (comments && !rootOf(pkg.text(comments) ?? "", "comments", W_NS)) return "comments_part_unreadable";
  const extended = relatedPart(pkg, EXTENDED_RELATIONSHIP);
  if (extended && !rootOf(pkg.text(extended) ?? "", "commentsEx", W15_NS)) return "comments_extended_part_unreadable";
  return "";
}

// The comment ids already used, by any prefix: comment elements, and the ranges and references in the document.
const usedIds = (xml: string): number[] =>
  [...xml.matchAll(/<(?:[\w.-]+:)?(?:comment|commentRangeStart|commentReference)\b[^>]*\s(?:[\w.-]+:)?id="(\d+)"/g)].map((match) => Number(match[1]));

// The comments one document collects while it is written, then writes into the package. Check commentsProblem
// first: a template whose comments parts cannot take more is written without comments.
export class CommentSheet {
  private readonly stored: Stored[] = [];
  private nextId: number;
  private nextPara = FIRST_PARA_ID;
  private readonly usedParaIds: Set<string>;

  constructor(private readonly pkg: WordPackage) {
    const existing = relatedPart(pkg, RELATIONSHIP_TYPES.comments);
    const texts = [pkg.text(DOCUMENT) ?? "", existing ? (pkg.text(existing) ?? "") : ""].join("");
    const ids = usedIds(texts);
    this.nextId = ids.length ? Math.max(...ids) + 1 : 0;
    this.usedParaIds = new Set([...texts.matchAll(/\b[\w.-]+:paraId="([0-9A-Fa-f]{8})"/g)].map((match) => match[1].toUpperCase()));
  }

  get size(): number {
    return this.stored.length;
  }

  // A new comment's id. Nothing is shown until the id is anchored (anchorComments) and the sheet written.
  add(comment: WordComment): number {
    const id = this.nextId;
    this.nextId += 1;
    this.stored.push({ ...comment, text: clipped(comment.text.trim() || " "), id, paraId: this.paraId() });
    return id;
  }

  // The comments part, its relationship and content type, and the commentsExtended part when a comment is a reply
  // or a resolved thread. Nothing changes when there are no comments.
  write(): void {
    if (!this.stored.length) return;
    this.writeComments();
    if (this.stored.some((comment) => comment.parent !== undefined || comment.done)) this.writeExtended();
  }

  private paraId(): string {
    let id: string;
    do {
      id = this.nextPara.toString(16).toUpperCase().padStart(8, "0");
      this.nextPara += 1;
    } while (this.usedParaIds.has(id));
    this.usedParaIds.add(id);
    return id;
  }

  // Each comment declares the namespaces it uses itself, so it can go under a root of any prefix.
  private commentXml(comment: Stored): string {
    const lines = comment.text.split(/\r?\n/).filter((line, _index, all) => line.trim() || all.length === 1);
    const paragraphs = lines.map((line, index) => {
      // The last paragraph carries the id a reply's commentEx names (w15:paraIdParent), as Word writes it.
      const id = index === lines.length - 1 ? ` w14:paraId="${comment.paraId}" xmlns:w14="${W14_NS}"` : "";
      return `<w:p${id}><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
    });
    return `<w:comment xmlns:w="${W_NS}" w:id="${comment.id}" w:author="${escapeXml(comment.author)}" w:initials="${escapeXml(initials(comment.author))}">${paragraphs.join("")}</w:comment>`;
  }

  // Appended to the part the template has, else a new part with its relationship and content type.
  private writePart(type: string, local: string, ns: string, entries: string, created: { name: string; stem: string; root: string; contentType: string }): void {
    const existing = relatedPart(this.pkg, type);
    const root = existing ? rootOf(this.pkg.text(existing) ?? "", local, ns) : null;
    if (existing && root) {
      this.pkg.setText(existing, appended(this.pkg.text(existing) ?? "", root, entries));
      return;
    }
    const part = this.pkg.has(created.name) ? this.pkg.addPart(created.stem, "xml", new Uint8Array()) : created.name;
    this.pkg.setText(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${created.root.replace("><", `>${entries}<`)}`);
    this.pkg.addOverride(part, created.contentType);
    this.pkg.relate(DOCUMENT, type, part.slice("word/".length));
  }

  private writeComments(): void {
    const entries = this.stored.map((comment) => this.commentXml(comment)).join("");
    this.writePart(RELATIONSHIP_TYPES.comments, "comments", W_NS, entries, {
      name: "word/comments.xml",
      stem: "word/comments-docgen",
      root: `<w:comments xmlns:w="${W_NS}"></w:comments>`,
      contentType: COMMENTS_TYPE,
    });
  }

  private writeExtended(): void {
    const byId = new Map(this.stored.map((comment) => [comment.id, comment]));
    const entries = this.stored
      .map((comment) => {
        const parent = comment.parent !== undefined ? byId.get(comment.parent) : undefined;
        return `<w15:commentEx xmlns:w15="${W15_NS}" w15:paraId="${comment.paraId}"${parent ? ` w15:paraIdParent="${parent.paraId}"` : ""} w15:done="${comment.done ? 1 : 0}"/>`;
      })
      .join("");
    this.writePart(EXTENDED_RELATIONSHIP, "commentsEx", W15_NS, entries, {
      name: "word/commentsExtended.xml",
      stem: "word/commentsExtended-docgen",
      root: `<w15:commentsEx xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15"></w15:commentsEx>`,
      contentType: EXTENDED_TYPE,
    });
  }
}

const rangeStart = (ids: readonly number[]) => ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join("");
const rangeEnd = (ids: readonly number[]) => ids.map((id) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`).join("");

// The written blocks with the comments anchored on their first paragraph of the export's own (one that opens with a
// bare <w:p>, never a paragraph kept from the template), or null when they hold none.
export function anchorComments(xml: string, ids: readonly number[]): string | null {
  if (!ids.length) return xml;
  const start = xml.indexOf("<w:p>");
  if (start === -1) return null;
  const end = xml.indexOf("</w:p>", start);
  if (end === -1) return null;
  const properties = xml.startsWith("<w:pPr>", start + 5) ? xml.indexOf("</w:pPr>", start) + "</w:pPr>".length : start + 5;
  return `${xml.slice(0, properties)}${rangeStart(ids)}${xml.slice(properties, end)}${rangeEnd(ids)}${xml.slice(end)}`;
}

// An empty paragraph in `styleId` holding the comments, for a place the export writes nothing of its own.
export function commentHolder(styleId: string, ids: readonly number[]): string {
  if (!ids.length) return "";
  return `<w:p><w:pPr><w:pStyle w:val="${escapeXml(styleId)}"/></w:pPr>${rangeStart(ids)}${rangeEnd(ids)}</w:p>`;
}
