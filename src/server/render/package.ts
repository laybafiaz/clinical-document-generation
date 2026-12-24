// A Word package being written from a template: every part kept as the template's own bytes unless it is changed
// here, new media parts and relationships added under ids that cannot collide with the template's, and the zip
// written back in the template's part order with the new parts after them.
import { zipSync } from "fflate";
import { escapeXml, wellFormedProblem } from "./xml";

export const RELATIONSHIP_TYPES = {
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
} as const;

const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPES = "[Content_Types].xml";
const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

// The relationships part of a part: word/document.xml -> word/_rels/document.xml.rels.
export function relationshipsPart(part: string): string {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

// A relationship target as a part name, from the part that holds the relationship.
export function targetPart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const segments = from.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

export interface Relationship {
  id: string;
  type: string;
  target: string;
}

export class WordPackage {
  private readonly order: string[];
  private readonly texts = new Map<string, string>();
  private readonly added = new Map<string, Uint8Array>();
  private drawingId: number;

  constructor(private readonly parts: Readonly<Record<string, Uint8Array>>) {
    this.order = Object.keys(parts);
    this.drawingId = this.highestDrawingId();
  }

  has(name: string): boolean {
    return name in this.parts || this.added.has(name) || this.texts.has(name);
  }

  text(name: string): string | null {
    const changed = this.texts.get(name);
    if (changed !== undefined) return changed;
    const bytes = this.parts[name] ?? this.added.get(name);
    return bytes ? decoder.decode(bytes) : null;
  }

  setText(name: string, xml: string): void {
    this.texts.set(name, xml);
  }

  // The names of the parts this package changed or added.
  changed(): string[] {
    return [...new Set([...this.texts.keys(), ...this.added.keys()])];
  }

  relationships(part: string): Relationship[] {
    const xml = this.text(relationshipsPart(part)) ?? "";
    return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((match) => ({
      id: /\sId="([^"]*)"/.exec(match[0])?.[1] ?? "",
      type: /\sType="([^"]*)"/.exec(match[0])?.[1] ?? "",
      target: /\sTarget="([^"]*)"/.exec(match[0])?.[1] ?? "",
    }));
  }

  // A new relationship from `part`, under an id the part's relationships do not use. The relationships part is
  // made when the part has none.
  relate(part: string, type: string, target: string): string {
    const name = relationshipsPart(part);
    const xml = this.text(name) ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${RELATIONSHIPS_NS}"></Relationships>`;
    const used = new Set(this.relationships(part).map((item) => item.id));
    let n = 1;
    while (used.has(`rIdDocGen${n}`)) n += 1;
    const id = `rIdDocGen${n}`;
    const entry = `<Relationship Id="${id}" Type="${escapeXml(type)}" Target="${escapeXml(target)}"/>`;
    this.setText(name, xml.includes("</Relationships>") ? xml.replace(/<\/Relationships>\s*$/, `${entry}</Relationships>`) : xml.replace(/<Relationships\b([^>]*)\/>/, `<Relationships$1>${entry}</Relationships>`));
    return id;
  }

  // A new part under a name the package does not hold: word/media/docgen-figure-1.png, then -2, and so on.
  addPart(stem: string, extension: string, data: Uint8Array): string {
    let n = 1;
    while (this.has(`${stem}-${n}.${extension}`)) n += 1;
    const name = `${stem}-${n}.${extension}`;
    this.added.set(name, data);
    return name;
  }

  // A content type for every part with this extension, unless the package has one.
  ensureDefault(extension: string, contentType: string): void {
    const xml = this.text(CONTENT_TYPES) ?? "";
    if (new RegExp(`<Default\\b[^>]*\\sExtension="${extension}"`, "i").test(xml)) return;
    this.setText(CONTENT_TYPES, xml.replace(/<\/Types>\s*$/, `<Default Extension="${extension}" ContentType="${contentType}"/></Types>`));
  }

  addOverride(part: string, contentType: string): void {
    const xml = this.text(CONTENT_TYPES) ?? "";
    this.setText(CONTENT_TYPES, xml.replace(/<\/Types>\s*$/, `<Override PartName="/${escapeXml(part)}" ContentType="${contentType}"/></Types>`));
  }

  // An id for a new drawing that no drawing in the template uses.
  nextDrawingId(): number {
    this.drawingId += 1;
    return this.drawingId;
  }

  // Every XML part the package changed or added, with its problem, when one is not well formed.
  problems(): { part: string; problem: string }[] {
    return this.changed()
      .filter((name) => /\.(?:xml|rels)$/i.test(name))
      .map((part) => ({ part, problem: wellFormedProblem(this.text(part) ?? "") }))
      .filter((item) => item.problem);
  }

  toZip(): Uint8Array {
    const files: Record<string, Uint8Array> = {};
    for (const name of [...this.order, ...[...this.texts.keys(), ...this.added.keys()].filter((key) => !(key in this.parts))]) {
      const text = this.texts.get(name);
      files[name] = text !== undefined ? encoder.encode(text) : (this.parts[name] ?? this.added.get(name)!);
    }
    return zipSync(files, { level: 6 });
  }

  private highestDrawingId(): number {
    let highest = 0;
    for (const name of this.order) {
      if (!/^word\/(?:document|header\d*|footer\d*)\.xml$/.test(name)) continue;
      for (const match of (this.text(name) ?? "").matchAll(/<wp:docPr\b[^>]*\sid="(\d+)"/g)) highest = Math.max(highest, Number(match[1]));
    }
    return highest;
  }
}
