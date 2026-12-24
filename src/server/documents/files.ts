import { createHash } from "node:crypto";
import { canDo, canPage } from "../auth/rbac";
import { safeSegment } from "../data/gcs";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { withDocumentLock } from "../locks";
import { fileText } from "../skill-sessions/sources";
import { contentTypeFor, extensionOf } from "../skills/files";
import { token } from "../skills/lifecycle";
import { safeFilename } from "../skills/workspace";
import { normalizeEmail } from "../../shared/email";
import type { User } from "../users/store";
import type { DocumentRecord } from "./store";

// A document's uploads: the files its author uploads for the document to be written from. (Not its "inputs": that
// word is taken by document_versions.inputs, the author's answers.) The bucket is the record, as for a skill's files:
// the bytes under documents/{id}/uploads/, and beside each one a small JSON description under
// documents/{id}/uploads-meta/, so an upload survives a restart without a schema change.
//
// A file is the document's only while its description says the document's current owner uploaded it, no earlier
// than the document was created. A description that fails either test (left by an earlier document that had the same
// id, say) is never listed, served, counted or removed through these routes.
//
// Removing a file hides it; the bucket keeps versioning on, so the removed bytes stay as a noncurrent version until a
// lifecycle rule is agreed with the data-retention owner.

export const DOCUMENT_FILE_EXTENSIONS = new Set([
  ".pdf", ".docx", ".pptx", ".md", ".txt", ".csv", ".json", ".xls", ".xlsx", ".png", ".jpg", ".jpeg", ".gif", ".webp",
]);
// Types whose text is read here; one that yields none is refused as unreadable. The others (PDF, spreadsheets,
// images) are kept whole for the model or the Library's loader to read.
const READ_AS_TEXT = new Set([".docx", ".pptx", ".md", ".txt", ".csv", ".json"]);

export const MAX_DOCUMENT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_DOCUMENT_FILES = 25;
export const ON_CONFLICT = ["cancel", "keep", "replace"] as const;
export type OnConflict = (typeof ON_CONFLICT)[number];

export interface DocumentFile {
  id: string;
  name: string;
  content_type: string;
  size: number;
  sha256: string;
  uploaded_by: string;
  uploaded_at: string;
  // "text": its text was read here (text_chars of it); "attachment": kept whole, read by the model or the loader.
  reading: "text" | "attachment";
  text_chars: number;
}

export interface FileRefusal {
  name: string;
  code: string;
  message: string;
}

export interface UploadResult {
  files: DocumentFile[];
  uploaded: DocumentFile[];
  refused: FileRefusal[];
}

const SAFE_ID = /^[A-Za-z0-9._-]{1,120}$/;
const safeId = (documentId: string) => SAFE_ID.test(documentId) && documentId !== "." && documentId !== "..";

// An id that could not be a document's (one that would climb out of documents/) is a 404, like any unknown id.
function documentPrefix(documentId: string): string {
  if (!safeId(documentId)) throw new HttpError(404, "not_found", "Document not found.");
  return `documents/${safeSegment(documentId)}/`;
}
export const uploadsPrefix = (documentId: string) => `${documentPrefix(documentId)}uploads/`;
const metaPrefix = (documentId: string) => `${documentPrefix(documentId)}uploads-meta/`;
const dataKey = (documentId: string, name: string) => `${uploadsPrefix(documentId)}${safeSegment(name)}`;
const metaKey = (documentId: string, name: string) => `${metaPrefix(documentId)}${safeSegment(name)}.json`;

const contentTypeOf = (name: string): string => (extensionOf(name) === ".txt" ? "text/plain" : contentTypeFor(name));

// --- access -----------------------------------------------------------------------------------------------------

// The page check comes before the lookup, so a persona without the documents pages gets the same 403 whether the id
// exists or not. The lookup reads the document's current row: a deleted document (its latest row a tombstone) or one
// never recorded is a 404, as on the document routes.
async function visibleDocument(deps: Deps, user: User, documentId: string): Promise<DocumentRecord> {
  if (!canPage(user.persona, "documents") && !canPage(user.persona, "document")) throw new HttpError(403, "forbidden", "Not allowed.");
  documentPrefix(documentId);
  const current = await deps.documents.currentOf(documentId);
  if (!current) throw new HttpError(404, "not_found", "Document not found.");
  const document = current.document;
  // A Document Author sees only their own documents (anyone else's is a 404, as on the document routes); a Business
  // Administrator may read any.
  const own = normalizeEmail(document.owner) === normalizeEmail(user.email);
  if (user.persona === "document-creator" && !own) throw new HttpError(404, "not_found", "Document not found.");
  return document;
}

// Only the author who owns the document changes its uploads.
async function ownedDocument(deps: Deps, user: User, documentId: string): Promise<DocumentRecord> {
  const document = await visibleDocument(deps, user, documentId);
  const own = normalizeEmail(document.owner) === normalizeEmail(user.email);
  if (!canDo(user.persona, "docgen.create") || !own) {
    throw new HttpError(403, "forbidden", "Only the document's author can change its uploads.");
  }
  return document;
}

// When the document was created: its first audit line (the create route writes "Created"). Null when the record
// carries no readable time, in which case only the owner test applies.
function createdAt(document: DocumentRecord): number | null {
  const at = Date.parse(document.audit[0]?.at_iso ?? "");
  return Number.isFinite(at) ? at : null;
}

function belongsTo(document: DocumentRecord, file: DocumentFile): boolean {
  if (typeof file.uploaded_by !== "string" || normalizeEmail(file.uploaded_by) !== normalizeEmail(document.owner)) return false;
  const uploaded = Date.parse(file.uploaded_at);
  if (!Number.isFinite(uploaded)) return false;
  const created = createdAt(document);
  return created === null || uploaded >= created;
}

// --- reading ----------------------------------------------------------------------------------------------------

async function readFiles(deps: Deps, document: DocumentRecord): Promise<DocumentFile[]> {
  const keys = (await deps.objects.list(metaPrefix(document.id))).filter((key) => key.endsWith(".json"));
  const files = await Promise.all(
    keys.map(async (key) => {
      const text = await deps.objects.readText(key);
      try {
        return text ? (JSON.parse(text) as DocumentFile) : null;
      } catch {
        return null;
      }
    }),
  );
  return files
    .filter((file): file is DocumentFile => file !== null && belongsTo(document, file))
    .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
}

export async function listDocumentFiles(deps: Deps, user: User, documentId: string): Promise<DocumentFile[]> {
  const document = await visibleDocument(deps, user, documentId);
  return readFiles(deps, document);
}

export async function downloadDocumentFile(deps: Deps, user: User, documentId: string, fileId: string): Promise<{ name: string; data: Uint8Array }> {
  const document = await visibleDocument(deps, user, documentId);
  const file = (await readFiles(deps, document)).find((item) => item.id === fileId);
  if (!file) throw new HttpError(404, "file_not_found", "File not found.");
  const data = await deps.objects.readBytes(dataKey(documentId, file.name));
  if (!data) throw new HttpError(404, "file_not_found", "File not found.");
  return { name: file.name, data: new Uint8Array(data) };
}

// --- writing ----------------------------------------------------------------------------------------------------

export interface DocumentUpload {
  filename: string;
  data: Uint8Array;
}

const refuse = (status: number, code: string, message: string, details?: unknown) => new HttpError(status, code, message, details);

function checkFile(name: string, data: Uint8Array): { reading: DocumentFile["reading"]; textChars: number } {
  const ext = extensionOf(name);
  if (!DOCUMENT_FILE_EXTENSIONS.has(ext)) {
    throw refuse(415, "unsupported_file_type", `This file type is not supported. Accepted types: ${[...DOCUMENT_FILE_EXTENSIONS].sort().join(", ")}.`);
  }
  if (data.byteLength === 0) throw refuse(422, "file_unreadable", "The file is empty.");
  if (data.byteLength > MAX_DOCUMENT_FILE_BYTES) {
    throw refuse(413, "file_too_large", `A file can be at most ${MAX_DOCUMENT_FILE_BYTES / (1024 * 1024)} MB.`);
  }
  if (!READ_AS_TEXT.has(ext)) return { reading: "attachment", textChars: 0 };
  // A .docx or .pptx whose declared uncompressed size passes the cap is refused here (413 archive_too_large).
  const text = fileText(name, Buffer.from(data)).trim();
  if (!text) throw refuse(422, "file_unreadable", "No text could be read from this file. Check that it opens, then upload it again.");
  return { reading: "text", textChars: text.length };
}

// One upload, given the files already there. `onConflict` decides a name already in use: cancel (409 file_exists),
// keep (both, under a new name) or replace. The same bytes under another name are refused as a duplicate.
async function addOne(deps: Deps, user: User, documentId: string, existing: DocumentFile[], upload: DocumentUpload, onConflict: OnConflict, now: Date): Promise<DocumentFile> {
  let name = safeSegment(safeFilename(upload.filename));
  const { reading, textChars } = checkFile(name, upload.data);
  const sha256 = createHash("sha256").update(upload.data).digest("hex");
  const sameName = existing.find((file) => file.name.toLowerCase() === name.toLowerCase());
  // Replacing a file with itself is allowed; any other copy of the same bytes is a duplicate.
  const sameBytes = existing.find((file) => file.sha256 === sha256 && !(onConflict === "replace" && file === sameName));
  if (sameBytes) {
    throw refuse(409, "duplicate_file", `This file is already uploaded as ${sameBytes.name}.`, { existing_name: sameBytes.name });
  }
  if (sameName) {
    if (onConflict === "keep") {
      const ext = extensionOf(name);
      const stem = name.slice(0, name.length - ext.length);
      do name = safeSegment(safeFilename(`${stem}-${token(2)}${ext}`));
      while (existing.some((file) => file.name.toLowerCase() === name.toLowerCase()));
    } else if (onConflict !== "replace") {
      throw refuse(409, "file_exists", "A file with that name is already uploaded. Replace it, keep both, or cancel.", { existing_name: sameName.name });
    }
  }
  if (existing.length - (sameName && onConflict === "replace" ? 1 : 0) >= MAX_DOCUMENT_FILES) {
    throw refuse(422, "too_many_files", `A document takes at most ${MAX_DOCUMENT_FILES} files.`);
  }

  const replaced = onConflict === "replace" ? sameName : undefined;
  const file: DocumentFile = {
    id: replaced?.id ?? token(4),
    name,
    content_type: contentTypeOf(name),
    size: upload.data.byteLength,
    sha256,
    uploaded_by: normalizeEmail(user.email),
    uploaded_at: now.toISOString(),
    reading,
    text_chars: textChars,
  };
  // The new object first, then its description; only then is a renamed replacement's old pair removed (description
  // before bytes), so a failure part-way never leaves the document without the file.
  await deps.objects.writeBytes(dataKey(documentId, name), upload.data, file.content_type);
  await deps.objects.writeText(metaKey(documentId, name), JSON.stringify(file), "application/json");
  if (replaced && replaced.name !== name) {
    await deps.objects.delete(metaKey(documentId, replaced.name));
    await deps.objects.delete(dataKey(documentId, replaced.name));
  }
  return file;
}

export function parseOnConflict(value: unknown): OnConflict {
  const text = value === null || value === undefined ? "cancel" : String(value);
  if ((ON_CONFLICT as readonly string[]).includes(text)) return text as OnConflict;
  throw refuse(422, "invalid_request", `on_conflict must be one of: ${ON_CONFLICT.join(", ")}.`, [
    { path: "on_conflict", message: `Use one of: ${ON_CONFLICT.join(", ")}.` },
  ]);
}

// Several files at once. Each is checked on its own: the ones that pass are stored, the ones that do not are
// reported with the reason. When none is stored, the first refusal is the response.
//
// Concurrency: the object store has no generation precondition (no ifGenerationMatch on create), so uploads to one
// document are serialized by this instance's document lock only. Two uploads racing on different Cloud Run instances
// could both pass the name, duplicate and count checks, and the later write would win; the service runs at one
// instance (see Makefile), which keeps the checks sound today.
export async function uploadDocumentFiles(deps: Deps, user: User, documentId: string, uploads: DocumentUpload[], onConflictValue: unknown): Promise<UploadResult> {
  const document = await ownedDocument(deps, user, documentId);
  const onConflict = parseOnConflict(onConflictValue);
  if (!uploads.length) throw refuse(422, "invalid_request", "Attach at least one file.", [{ path: "file", message: "Attach at least one file." }]);
  return withDocumentLock(documentId, async () => {
    const files = await readFiles(deps, document);
    const uploaded: DocumentFile[] = [];
    const refused: FileRefusal[] = [];
    let firstError: HttpError | null = null;
    for (const upload of uploads) {
      try {
        const file = await addOne(deps, user, documentId, files, upload, onConflict, deps.now());
        const at = files.findIndex((item) => item.id === file.id);
        if (at >= 0) files[at] = file;
        else files.push(file);
        uploaded.push(file);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        firstError ??= error;
        refused.push({ name: upload.filename, code: error.code, message: error.message });
      }
    }
    if (!uploaded.length && firstError) {
      throw refuse(firstError.status, firstError.code, firstError.message, { refused, ...(isRecord(firstError.details) ? firstError.details : {}) });
    }
    return { files, uploaded, refused };
  });
}

export async function removeDocumentFile(deps: Deps, user: User, documentId: string, fileId: string): Promise<DocumentFile[]> {
  const document = await ownedDocument(deps, user, documentId);
  return withDocumentLock(documentId, async () => {
    const files = await readFiles(deps, document);
    const file = files.find((item) => item.id === fileId);
    if (!file) throw new HttpError(404, "file_not_found", "File not found.");
    // The description first: once it is gone the file is no longer listed or served, whatever happens to the bytes.
    await deps.objects.delete(metaKey(documentId, file.name));
    await deps.objects.delete(dataKey(documentId, file.name));
    return files.filter((item) => item.id !== fileId);
  });
}

// Every upload of a deleted document, descriptions before bytes. Called by DELETE /api/documents/{id}, which has
// already checked that the caller may delete the document. Bucket versioning keeps the bytes as noncurrent versions.
export async function deleteDocumentUploads(deps: Deps, documentId: string): Promise<void> {
  if (!safeId(documentId)) return;
  for (const key of await deps.objects.list(metaPrefix(documentId))) await deps.objects.delete(key);
  for (const key of await deps.objects.list(uploadsPrefix(documentId))) await deps.objects.delete(key);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
