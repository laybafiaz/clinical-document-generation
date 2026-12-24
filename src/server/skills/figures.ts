// Images copied from a test run's source files into its test document (PM's dev01 list, stories 4 and 10;
// DF-407: "link copied graphs and images back to their source").
//
// The figures of a source file are: the file itself when it is an image; the images embedded in a Word,
// PowerPoint or Excel file (their media folder); and the raster images stored in a PDF, as JPEG (DCTDecode) or
// as 8-bit RGB or grey pixels (FlateDecode), which are written out as PNG. A chart a PDF draws as vector paths is
// not an image there and is not found. Each figure is saved under the skill's workspace so the document can show
// it, and the model is shown it labelled F1, F2, ... and places one by writing [[FIGURE Fn]] on its own line. The
// marker becomes the image, captioned with a link to the source file it came from.
import { extname } from "node:path";
import { Unzlib, zlibSync } from "fflate";
import type { ObjectStore } from "../data/gcs";
import { bytesPart, textPart, type Part } from "../genai/vertex";
import { parseAttestationImage } from "../../lib/render/attestationFooter";
import { unitHeading, uploadSourceId, type SampleUnit } from "../../lib/sampleRun";
import type { SkillFile, SkillRecord } from "../../shared/api/skills";
import { unzipBounded } from "../skill-sessions/sources";
import { fileBytes, skillPrefix } from "./workspace";

const IMAGE_FILES: Readonly<Record<string, Figure["mime"]>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const OFFICE_MEDIA = /^(?:word|ppt|xl)\/media\/[^/]+\.(png|jpe?g)$/i;
const OFFICE_FILES = new Set([".docx", ".pptx", ".xlsx"]);

// Small images are logos, bullets and rules, not figures.
export const MIN_SIDE_PX = 64;
export const MAX_FIGURES_PER_FILE = 12;
export const MAX_FIGURES = 24;
export const MAX_FIGURE_BYTES = 2 * 1024 * 1024;
// The extracted figures sent with one run, together. The attached documents have their own budget
// (generate.ts INLINE_LIMIT), and a request is capped near 20 MB.
// Declared (uncompressed) bytes of the media entries one Office file may have inflated, together.
export const OFFICE_MEDIA_BUDGET = 8 * 1024 * 1024;
// The media entries one Office file may have inflated, logos and icons included, before the figure checks.
export const MAX_OFFICE_MEDIA_ENTRIES = 64;
export const FIGURE_BYTES_BUDGET = 4 * 1024 * 1024;

export interface Figure {
  // F1, F2, ... in the order the run's files are sent.
  id: string;
  fileId: string;
  fileName: string;
  // The figure's place in its file, from 1; 0 is the file itself.
  index: number;
  mime: "image/png" | "image/jpeg" | "image/webp";
  data: Uint8Array;
  // Set on a page the document agents rendered as an image (skills/extract.ts): the page it shows, from 1.
  page?: number;
}

export type Found = Pick<Figure, "index" | "mime" | "data" | "page">;

// --- extraction ---------------------------------------------------------------------------------------------------

// VP8 and VP8L only. parseAttestationImage does not read WebP, so without this a WebP skipped the size check.
function webpSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 25) return null;
  const tag = (at: number, length: number) => String.fromCharCode(...data.subarray(at, at + length));
  if (tag(0, 4) !== "RIFF" || tag(8, 4) !== "WEBP") return null;
  const format = tag(12, 4);
  if (format === "VP8 " && data.length >= 30 && data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
    return { width: data[26] | ((data[27] & 0x3f) << 8), height: data[28] | ((data[29] & 0x3f) << 8) };
  }
  if (format === "VP8L" && data.length >= 25 && data[20] === 0x2f) {
    const bits = data[21] | (data[22] << 8) | (data[23] << 16) | (data[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function bigEnough(data: Uint8Array): boolean {
  if (data.length > MAX_FIGURE_BYTES) return false;
  const image = parseAttestationImage(data);
  if (image) return image.widthPx >= MIN_SIDE_PX && image.heightPx >= MIN_SIDE_PX;
  const webp = webpSize(data);
  return Boolean(webp && webp.width >= MIN_SIDE_PX && webp.height >= MIN_SIDE_PX);
}

// fflate inflates an entry into a buffer of its DECLARED size before bigEnough runs, so the declared size is
// checked here, in the unzip filter: an entry over the per-figure cap, past the media-entry count, or one that
// would take the file past its budget is never inflated, and the entries that fit are kept. The figure count
// (MAX_FIGURES_PER_FILE) is applied after bigEnough, by fileFigures, so small logos never use up a file's figures.
// The declared size cannot be lied about upward: fflate (0.8.x) inflates into that fixed buffer (no resize), so an
// entry that expands further is cut at the declared size.
function officeFigures(data: Uint8Array): Found[] {
  let accepted = 0;
  let declared = 0;
  let entries: Record<string, Uint8Array> | null;
  try {
    entries = unzipBounded(data, OFFICE_MEDIA_BUDGET, (entry) => {
      if (!OFFICE_MEDIA.test(entry.name) || entry.originalSize > MAX_FIGURE_BYTES || accepted >= MAX_OFFICE_MEDIA_ENTRIES) return false;
      if (declared + entry.originalSize > OFFICE_MEDIA_BUDGET) return false;
      declared += entry.originalSize;
      accepted++;
      return true;
    });
  } catch {
    return []; // not a readable archive
  }
  if (!entries) return [];
  return Object.keys(entries)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => ({ name, bytes: entries[name] }))
    .filter(({ bytes }) => bigEnough(bytes))
    .map(({ name, bytes }, at) => ({ index: at + 1, mime: /\.png$/i.test(name) ? "image/png" : "image/jpeg", data: bytes }));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, body: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + body.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(body, 8);
  view.setUint32(8 + body.length, crc32(chunk.subarray(4, 8 + body.length)));
  return chunk;
}

// 8-bit RGB or grey pixels as a PNG. `filtered` rows already start with a PNG filter byte (a PDF PNG predictor).
export function pixelsToPng(width: number, height: number, channels: 1 | 3, pixels: Uint8Array, filtered: boolean): Uint8Array | null {
  const row = width * channels;
  const scanlines = filtered ? pixels : new Uint8Array((row + 1) * height);
  if (filtered) {
    if (pixels.length < (row + 1) * height) return null;
  } else {
    if (pixels.length < row * height) return null;
    for (let y = 0; y < height; y++) scanlines.set(pixels.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, channels === 3 ? 2 : 0, 0, 0, 0], 8);
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, pngChunk("IHDR", header), pngChunk("IDAT", zlibSync(scanlines.subarray(0, (row + 1) * height))), pngChunk("IEND", new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}

// A direct number only. `/Length 16 0 R` is an indirect reference: the digits are an object number, not the
// length, and reading them (and dropping the last digit) cuts the image short.
const number = (dict: string, key: string): number | undefined => {
  const match = new RegExp(`/${key}\\s+(\\d+)(?!\\d|\\s+\\d+\\s+R)`).exec(dict);
  return match ? Number(match[1]) : undefined;
};

// An image's pixels are decoded only when its declared size is at most this, and never past its declared size.
export const MAX_DECODED_BYTES = 24 * 1024 * 1024;
// A dictionary longer than this is not an image's.
const MAX_DICT_CHARS = 8192;
// Compressed bytes inflated per step, so the output of one step stays small.
const INFLATE_STEP = 4096;
const STOP = new Error("figure_decoded");

// At most `limit` bytes of a zlib stream: inflated a step at a time, stopping once `limit` bytes are out, so a
// small stream that declares a small image cannot inflate into a large one. Null when the stream is not zlib.
export function inflateBounded(stream: Uint8Array, limit: number): Uint8Array | null {
  const out = new Uint8Array(limit);
  let size = 0;
  const inflater = new Unzlib((chunk) => {
    const room = limit - size;
    out.set(chunk.length > room ? chunk.subarray(0, room) : chunk, size);
    size += Math.min(chunk.length, room);
    if (size >= limit) throw STOP;
  });
  try {
    for (let at = 0; at < stream.length; at += INFLATE_STEP) {
      inflater.push(stream.subarray(at, at + INFLATE_STEP), at + INFLATE_STEP >= stream.length);
    }
  } catch (error) {
    if (error !== STOP) return null;
  }
  return out.subarray(0, size);
}

// The image XObjects of a PDF, in file order, in one forward pass: each `stream` keyword is matched with the latest
// `obj` before it, and every byte is read a bounded number of times, however many objects the file holds. A
// stream's length is read from /Length when it is a number, and otherwise runs to its endstream.
export function pdfFigures(data: Uint8Array): Found[] {
  const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");
  const found: Found[] = [];
  let nextObj = text.indexOf("obj");
  let nextEnd = 0;
  let at = 0;
  while (found.length < MAX_FIGURES_PER_FILE) {
    const keyword = text.indexOf("stream", at);
    if (keyword < 0) break;
    at = keyword + 6;
    let lastObj = -1;
    while (nextObj >= 0 && nextObj < keyword) {
      lastObj = nextObj;
      nextObj = text.indexOf("obj", nextObj + 3);
    }
    if (text.startsWith("end", keyword - 3) || lastObj < 0 || keyword - lastObj > MAX_DICT_CHARS) continue;
    const eol = text.startsWith("\r\n", at) ? 2 : text[at] === "\n" ? 1 : 0;
    if (!eol) continue;
    const region = text.slice(lastObj, keyword);
    const open = region.indexOf("<<");
    if (open < 0) continue;
    const dict = region.slice(open + 2);
    const start = at + eol;
    const declared = number(dict, "Length");
    let end: number;
    if (declared !== undefined && start + declared <= data.length) end = start + declared;
    else {
      if (nextEnd >= 0 && nextEnd < start) nextEnd = text.indexOf("endstream", start);
      end = nextEnd;
    }
    if (end <= start) continue;
    at = end;
    if (!/\/Subtype\s*\/Image\b/.test(dict)) continue;
    let stream = data.subarray(start, end);
    while (stream.length && (stream[stream.length - 1] === 0x0a || stream[stream.length - 1] === 0x0d)) stream = stream.subarray(0, stream.length - 1);
    const filter = /\/Filter\s*\[?\s*\/(\w+)\s*\]?/.exec(dict)?.[1];
    if (filter === "DCTDecode") {
      if (bigEnough(stream)) found.push({ index: found.length + 1, mime: "image/jpeg", data: stream.slice() });
      continue;
    }
    if (filter !== "FlateDecode") continue;
    const width = number(dict, "Width");
    const height = number(dict, "Height");
    const colours = /\/ColorSpace\s*\/(DeviceRGB|DeviceGray)\b/.exec(dict)?.[1];
    if (!width || !height || width < MIN_SIDE_PX || height < MIN_SIDE_PX || number(dict, "BitsPerComponent") !== 8 || !colours) continue;
    const predictor = number(dict, "Predictor") ?? 1;
    if (predictor !== 1 && predictor < 10) continue;
    const channels = colours === "DeviceRGB" ? 3 : 1;
    const expected = (width * channels + (predictor >= 10 ? 1 : 0)) * height;
    if (expected > MAX_DECODED_BYTES) continue;
    const pixels = inflateBounded(stream, expected);
    if (!pixels) continue;
    const png = pixelsToPng(width, height, channels, pixels, predictor >= 10);
    if (png && png.length <= MAX_FIGURE_BYTES) found.push({ index: found.length + 1, mime: "image/png", data: png });
  }
  return found;
}

export function fileFigures(name: string, data: Uint8Array): Found[] {
  const ext = extname(name).toLowerCase();
  if (IMAGE_FILES[ext]) return bigEnough(data) ? [{ index: 0, mime: IMAGE_FILES[ext], data }] : [];
  if (OFFICE_FILES.has(ext)) return officeFigures(data).slice(0, MAX_FIGURES_PER_FILE);
  if (ext === ".pdf") return pdfFigures(data);
  return [];
}

// The charts a file holds that are not figures here, so the model can name each in its placeholder: an Office
// file's native charts (its charts parts, which the application draws) and its media that is not PNG or JPEG
// (EMF and WMF drawings, the previews of embedded objects, and GIF, TIFF or BMP images); an image file of those
// types is one. Only names are read: no entry is inflated. A PDF's vector charts are not counted: telling one from
// the rules and boxes of a table means parsing its pages' drawing, and a guess would name charts that are not there.
const OFFICE_CHARTS = /^(?:word|ppt|xl)\/charts\/chart(?:Ex)?\d+\.xml$/i;
const OFFICE_UNSHOWN_MEDIA = /^(?:word|ppt|xl)\/media\/[^/]+\.(?:emf|wmf|gif|tiff?|bmp)$/i;
const UNSHOWN_FILES = new Set([".emf", ".wmf", ".gif", ".tif", ".tiff", ".bmp"]);

export function unshownCharts(name: string, data: Uint8Array): number {
  const ext = extname(name).toLowerCase();
  if (UNSHOWN_FILES.has(ext)) return 1;
  if (!OFFICE_FILES.has(ext)) return 0;
  let count = 0;
  try {
    unzipBounded(data, OFFICE_MEDIA_BUDGET, (entry) => {
      if (OFFICE_CHARTS.test(entry.name) || OFFICE_UNSHOWN_MEDIA.test(entry.name)) count++;
      return false;
    });
  } catch {
    return 0; // not a readable archive
  }
  return count;
}

// --- storage and the run --------------------------------------------------------------------------------------

const EXTENSION: Record<Figure["mime"], string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export const figurePath = (skillId: string, fileId: string, index: number, mime: Figure["mime"]): string =>
  `${skillPrefix(skillId)}figures/${encodeURIComponent(fileId)}/${index}.${EXTENSION[mime]}`;

export const figureUrl = (skillId: string, fileId: string, index: number): string =>
  `/api/skills/${encodeURIComponent(skillId)}/files/${encodeURIComponent(fileId)}/figures/${index}`;

export const sourceUrl = (skillId: string, fileId: string): string => `/api/skills/${encodeURIComponent(skillId)}/files/${encodeURIComponent(fileId)}`;

// A file's charts that cannot be shown (unshownCharts).
export interface UnshownCharts {
  fileId: string;
  count: number;
}

export interface RunFigures {
  figures: Figure[];
  unshown: UnshownCharts[];
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, at) => byte === b[at]);

// The figures of the files one run reads, numbered across the run, each saved so the document can show it, and
// the charts of each file that cannot be. A saved figure is written again when its bytes differ: a change to which
// media entries are taken (the logo check, the budgets) can give an index another image, and the document must
// show the one the model was shown. `extracted` gives a file's figures as the document agents read them
// (skills/extract.ts extractedFigures), by file id, in place of this server's own reading of the file; that file's
// charts are tables in its text, so none of them is counted as unshown.
export async function runFigures(
  objects: ObjectStore,
  skill: SkillRecord,
  files: readonly SkillFile[],
  extracted: ReadonlyMap<string, readonly Found[]> = new Map(),
): Promise<RunFigures> {
  const figures: Figure[] = [];
  const unshown: UnshownCharts[] = [];
  let sent = 0;
  for (const file of files) {
    let found = extracted.get(file.id);
    if (!found) {
      // Every file is read for the charts it cannot show, even once the figure cap is reached, so none goes unnamed.
      const data = await fileBytes(objects, skill.id, file);
      if (!data) continue;
      const count = unshownCharts(file.name, data);
      if (count) unshown.push({ fileId: file.id, count });
      if (figures.length >= MAX_FIGURES) continue;
      found = fileFigures(file.name, data);
    }
    for (const item of found) {
      if (figures.length >= MAX_FIGURES) break;
      if (item.index !== 0) {
        if (sent + item.data.length > FIGURE_BYTES_BUDGET) continue;
        sent += item.data.length;
      }
      const figure: Figure = { id: `F${figures.length + 1}`, fileId: file.id, fileName: file.name, ...item };
      if (figure.index !== 0) {
        const key = figurePath(skill.id, file.id, figure.index, figure.mime);
        const saved = await objects.readBytes(key);
        if (!saved || !sameBytes(saved, figure.data)) await objects.writeBytes(key, figure.data, figure.mime);
      }
      figures.push(figure);
    }
  }
  return { figures, unshown };
}

// What the model is told about the figures and is shown of them: the instruction, then each figure labelled with
// its id and the attached document it comes from. An image file is already attached whole, so it is named, not
// sent again. Then each document's charts that cannot be shown, so a placeholder names the chart it stands for.
// Nothing when there are neither.
export function figureParts(figures: readonly Figure[], files: readonly SkillFile[], unshown: readonly UnshownCharts[] = []): Part[] {
  const documentOf = (fileId: string) => files.findIndex((file) => file.id === fileId) + 1;
  const parts: Part[] = [];
  if (figures.length) {
    parts.push(
      textPart(
        [
          `The documents contain ${figures.length} figure${figures.length === 1 ? "" : "s"}, F1 to F${figures.length}.`,
          "Where the skill calls for a figure, chart or image from the sources, place it by writing a line with only [[FIGURE Fn]] at that point, for example [[FIGURE F1]].",
          "When the template or skill has a heading for figures, plots or charts, place each figure that belongs there under that heading.",
          "Place a figure only where it belongs, at most once, and never describe one you have not placed.",
        ].join(" "),
      ),
    );
  }
  const missing = unshown.filter((item) => documentOf(item.fileId) > 0);
  if (missing.length) {
    parts.push(
      textPart(
        [
          ...missing.map(
            (item) =>
              `Attached document ${documentOf(item.fileId)} has ${item.count} chart${item.count === 1 ? "" : "s"} that cannot be shown here (drawn by the application, or stored in a format that is not an image here).`,
          ),
          "Where the skill calls for one of these charts, write a placeholder that names it by its title or caption in that document, for example [Figure not available: Mean plasma concentration over time], never a figure marker and never an empty space.",
        ].join(" "),
      ),
    );
  }
  for (const figure of figures) {
    const document = files.findIndex((file) => file.id === figure.fileId) + 1;
    if (figure.index === 0) {
      parts.push(textPart(`--- Figure ${figure.id} is attached document ${document} ---`));
      continue;
    }
    parts.push(textPart(`--- Figure ${figure.id} (from attached document ${document}) ---`));
    parts.push(bytesPart(figure.data, figure.mime));
  }
  return parts;
}

const MARKER = /^[ \t]*\[\[FIGURE (F\d+)\]\][ \t]*$/gm;

// A file name as plain markdown text. Dropped: brackets and backslashes, which would end the alt text or read as
// TeX delimiters, and angle brackets, which the page's HTML tidying reads as tags even escaped (stored names never
// hold any of these: workspace.ts safeStem). Escaped: what markdown or the page's TeX tidying would read.
export function captionName(fileName: string): string {
  return fileName.replace(/[[\]\\<>\n\r]/g, "").replace(/[`*_$~|]/g, "\\$&");
}

// A figure and its caption line, linking its source file; a rendered page says which page of the file it shows.
function figureBlock(skillId: string, figure: Figure): string {
  const name = captionName(figure.fileName);
  const caption = figure.page ? `Page ${figure.page} of` : "Source:";
  return `![Figure ${figure.id.slice(1)} from ${name}](${figureUrl(skillId, figure.fileId, figure.index)})\n\n*${caption} [${name}](${sourceUrl(skillId, figure.fileId)})*`;
}

// What a marker for no figure becomes, so the reader sees that a figure was meant there.
export const FIGURE_NOT_AVAILABLE = "*Figure not available.*";

// Each marker as the figure, captioned with a link to its source file. A marker for no figure is a short note.
export function placeFigures(markdown: string, skillId: string, figures: readonly Figure[]): string {
  const byId = new Map(figures.map((figure) => [figure.id, figure]));
  return markdown
    .replace(MARKER, (_line, id: string) => {
      const figure = byId.get(id);
      return figure ? figureBlock(skillId, figure) : FIGURE_NOT_AVAILABLE;
    })
    .replace(/\n{3,}/g, "\n\n");
}

// A section heading that asks for figures: "Supportive Figures", "Plots", "Charts and Graphs".
const FIGURE_HEADING = /\b(?:figures?|plots?|charts?|graphs?)\b/i;

export interface SectionFigures {
  // Each section's figure blocks, keyed by its section id, shown after its text.
  blocks: Map<string, string>;
  // The figures no section asks for, for the appendix.
  rest: Figure[];
}

// The document agents write the section text and do not place [[FIGURE Fn]] markers, so the web places the run's
// figures: under the sections whose heading asks for figures, plots or charts, in order. A figure goes to the first
// such section that names its file among its sources, or else to the first such section. A section not applicable
// or not generated takes none. Deterministic: the same units and figures place the same way.
export function sectionFigures(skillId: string, units: readonly SampleUnit[], figures: readonly Figure[]): SectionFigures {
  const targets = units.filter((unit) => unit.status !== "NOT_APPLICABLE" && unit.status !== "NOT_GENERATED" && FIGURE_HEADING.test(unitHeading(unit)));
  const placed = new Map<string, Figure[]>();
  const rest: Figure[] = [];
  for (const figure of figures) {
    const source = uploadSourceId(skillId, figure.fileName);
    const target = targets.find((unit) => unit.sources.includes(source)) ?? targets[0];
    if (!target) {
      rest.push(figure);
      continue;
    }
    placed.set(target.sectionId, [...(placed.get(target.sectionId) ?? []), figure]);
  }
  const blocks = new Map([...placed].map(([sectionId, items]) => [sectionId, items.map((figure) => figureBlock(skillId, figure)).join("\n\n")]));
  return { blocks, rest };
}

// The figures no section asks for, listed after the sections, each linked to its source file.
export function figuresAppendix(skillId: string, figures: readonly Figure[]): string {
  if (!figures.length) return "";
  return `\n\n## Figures\n\n${figures.map((figure) => figureBlock(skillId, figure)).join("\n\n")}\n`;
}

// Where a source file's extraction by the document agents is cached (skills/extract.ts extractCachePath).
export const extractPrefix = (skillId: string, fileId: string): string => `${skillPrefix(skillId)}figures/extract/${encodeURIComponent(fileId)}/`;

// Drop the saved copies of a source file's figures, and its cached extraction, when that file is removed or replaced.
export async function deleteFigures(objects: ObjectStore, skillId: string, fileId: string): Promise<void> {
  for (const prefix of [`${skillPrefix(skillId)}figures/${encodeURIComponent(fileId)}/`, extractPrefix(skillId, fileId)]) {
    for (const key of await objects.list(prefix)) await objects.delete(key);
  }
}

// --- serving ------------------------------------------------------------------------------------------------------

// A saved figure of a source file the caller may already open: index 0 is an image file itself, with its own
// image type so a page can show it. Null when there is no such figure.
export async function figureBytes(objects: ObjectStore, skillId: string, file: SkillFile, index: number): Promise<{ data: Uint8Array; mime: string } | null> {
  if (!Number.isInteger(index) || index < 0) return null;
  if (index === 0) {
    const mime = IMAGE_FILES[extname(file.name).toLowerCase()];
    const data = mime ? await fileBytes(objects, skillId, file) : null;
    return mime && data ? { data, mime } : null;
  }
  for (const mime of Object.keys(EXTENSION) as Figure["mime"][]) {
    const data = await objects.readBytes(figurePath(skillId, file.id, index, mime));
    if (data) return { data, mime };
  }
  return null;
}
