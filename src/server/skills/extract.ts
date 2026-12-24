// A test run's PDF, Word and Excel inputs read by the document agents (POST /extract, agents/client.ts extract): the text
// sent as the file's inline source, with its `[[page N]]` markers kept for the agents' chunker, and the images and
// rendered pages that join the run's figures (figures.ts runFigures). Each answer is cached per stored file, so a
// regeneration or a repeated run does not extract the file again.
//
// Never logged: a file's name, bytes or text. The client logs the call by correlationId and counts.
import { createHash, randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { AgentsClient, ExtractOutcome } from "../agents/client";
import { EXTRACT_MEDIA_TYPES, EXTRACT_WARNINGS, ExtractResponse, type ExtractMediaType } from "../agents/contract";
import type { ObjectStore } from "../data/gcs";
import type { SkillFile } from "../../shared/api/skills";
import { extractPrefix, MAX_FIGURE_BYTES, MAX_FIGURES_PER_FILE, MIN_SIDE_PX, type Found } from "./figures";

// DECIDED (Decision Log T2, T3 follow-up): an Excel workbook (.xlsx) is read by /extract like a PDF or a Word file, a
// sheet to a page. A macro-enabled workbook (.xlsm) and the older .xls are not, and stay left out as unsupported.
export const EXTRACT_SUFFIXES: Readonly<Record<string, ExtractMediaType>> = {
  ".pdf": EXTRACT_MEDIA_TYPES.pdf,
  ".docx": EXTRACT_MEDIA_TYPES.docx,
  ".xlsx": EXTRACT_MEDIA_TYPES.xlsx,
};

export const extractMediaType = (name: string): ExtractMediaType | undefined => EXTRACT_SUFFIXES[extname(name).toLowerCase()];

// --- the cache --------------------------------------------------------------------------------------------------

// DECIDED: an extraction is cached under the skill's figures/extract/<fileId>/ prefix, keyed by the file's size and
// the cache's version. A file id is new on every upload and replacement (files.ts addFile), and deleteFigures drops
// the prefix when the file is removed or replaced, so a re-upload never reads a stale answer. The entry also holds
// the bytes' SHA-256, checked whenever the bytes are at hand. An answer cut short by the agents' time budget is not
// cached, so the next run tries the whole file again.
// Version 2 holds the answer's `metadata` (docgen-extract 1.1); a version 1 entry is never read, so a file read
// before is extracted again, lazily, the next time a run needs it.
const CACHE_VERSION = 2;

export const extractCachePath = (skillId: string, file: Pick<SkillFile, "id" | "size">): string =>
  `${extractPrefix(skillId, file.id)}${Number(file.size) || 0}-v${CACHE_VERSION}.json`;

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

interface CacheEntry {
  sha256: string;
  result: ExtractResponse;
}

// The cached answer for this stored file, or null. With `data`, only an entry for exactly these bytes.
export async function cachedExtraction(objects: ObjectStore, skillId: string, file: Pick<SkillFile, "id" | "size">, data?: Uint8Array): Promise<ExtractResponse | null> {
  try {
    const raw = await objects.readText(extractCachePath(skillId, file));
    if (!raw) return null;
    const entry = JSON.parse(raw) as Partial<CacheEntry>;
    if (data && entry.sha256 !== sha256(data)) return null;
    const parsed = ExtractResponse.safeParse(entry.result);
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // an unreadable entry is a miss
  }
}

async function cache(objects: ObjectStore, skillId: string, file: Pick<SkillFile, "id" | "size">, data: Uint8Array, result: ExtractResponse): Promise<void> {
  if (result.warnings.includes(EXTRACT_WARNINGS.timeBudget)) return;
  try {
    await objects.writeText(extractCachePath(skillId, file), JSON.stringify({ sha256: sha256(data), result } satisfies CacheEntry), "application/json");
  } catch {
    // A cache that cannot be written only costs the next run another extraction.
  }
}

// --- the call ---------------------------------------------------------------------------------------------------

export type FileExtraction = ExtractOutcome & { cached?: boolean };

// One PDF, Word or Excel file read by the agents, from the cache when it holds these bytes.
// DECIDED: one call per file, with images and renderPages. The agents render only the pages a figure needs: a page
// whose drawing is a vector chart that gave no raster image, and, for a PDF with no text layer, its first pages,
// each capped at 12 (renders_capped). A text PDF's pages are never sent as pictures of its text.
export async function extractFile(
  objects: ObjectStore,
  client: AgentsClient,
  skillId: string,
  file: SkillFile,
  data: Uint8Array,
  signal?: AbortSignal,
): Promise<FileExtraction> {
  const mediaType = extractMediaType(file.name);
  if (!mediaType || !client.extract) return { ok: false, code: "unavailable" };
  const hit = await cachedExtraction(objects, skillId, file, data);
  if (hit) return { ok: true, result: hit, cached: true };
  const outcome = await client.extract({ fileName: file.name, mediaType, bytes: data, correlationId: randomUUID(), options: { images: true, renderPages: true } }, { signal });
  if (outcome.ok) await cache(objects, skillId, file, data, outcome.result);
  return outcome;
}

// --- the text ---------------------------------------------------------------------------------------------------

// DECIDED: the file's text as one inline source reads it, before any cut, is the agents' text as it is: its page
// markers kept (the agents rewrite a document's own "[[page N]]" line, so every marker is theirs), and its charts'
// tables already in it, each under a "Chart N: <title>" line. `charts` repeats those tables and is not added again.
export const extractedText = (result: Pick<ExtractResponse, "text">): string => result.text;

const PAGE_MARKER = /\n\[\[page \d+\]\]/g;

// At most `max` characters of `text`, keeping the beginning: cut before the last page marker that fits when it
// keeps at least half, else at the last paragraph or line break that does, else at `max`.
export function cutText(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const head = text.slice(0, max);
  const markers = [...head.matchAll(PAGE_MARKER)].map((match) => match.index ?? -1).filter((at) => at >= max / 2);
  const at = markers.length ? markers[markers.length - 1] : Math.max(head.lastIndexOf("\n\n"), head.lastIndexOf("\n"));
  return { text: (at >= max / 2 ? head.slice(0, at) : head).trimEnd(), cut: true };
}

// --- the figures ------------------------------------------------------------------------------------------------

// The images of one extraction as figures (figures.ts runFigures), in the agents' order, numbered from 1: small
// ones (logos, rules) and any over the per-figure size are dropped, at most MAX_FIGURES_PER_FILE kept. A rendered
// page carries its page number, for its caption. For a PDF with no text layer only its rendered pages are taken,
// as its raster images are the same scans.
export function extractedFigures(result: Pick<ExtractResponse, "images" | "warnings">): Found[] {
  const rendered = result.images.filter((image) => image.kind === "rendered");
  const scanned = result.warnings.includes(EXTRACT_WARNINGS.noTextLayer) && rendered.length > 0;
  const found: Found[] = [];
  for (const image of scanned ? rendered : result.images) {
    if (found.length >= MAX_FIGURES_PER_FILE) break;
    if (image.width < MIN_SIDE_PX || image.height < MIN_SIDE_PX) continue;
    const data = new Uint8Array(Buffer.from(image.bytes, "base64"));
    if (!data.length || data.length > MAX_FIGURE_BYTES) continue;
    found.push({ index: found.length + 1, mime: image.mime, data, ...(image.kind === "rendered" && image.page > 0 ? { page: image.page } : {}) });
  }
  return found;
}

// For a PDF with no text layer whose pages were not all included as images (the agents' renders_capped, or this
// server's own cap), how many were: the panel says "only the first N pages". Null otherwise.
export function scannedPagesShown(result: Pick<ExtractResponse, "images" | "warnings" | "pages">): number | null {
  if (!result.warnings.includes(EXTRACT_WARNINGS.noTextLayer)) return null;
  const shown = extractedFigures(result).filter((found) => found.page !== undefined).length;
  return result.warnings.includes(EXTRACT_WARNINGS.rendersCapped) || shown < result.pages ? shown : null;
}
