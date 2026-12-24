// A document's input files (DF-72): the calls behind the document page's Files dialog. Uploads go through
// XMLHttpRequest, one file per request, because fetch cannot report upload progress.

import { apiRequest, authHeaders, UNAUTHENTICATED_EVENT } from "./backend";
import { errorFromBody } from "./transport";

export interface DocumentFile {
  id: string;
  name: string;
  content_type: string;
  size: number;
  uploaded_by: string;
  uploaded_at: string;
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

// What to do when the name is already taken: refuse (file_exists), replace that file, or keep both.
export type OnConflict = "cancel" | "replace" | "keep";

export const MAX_DOCUMENT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_DOCUMENT_FILES = 25;
const EXTENSIONS = [".pdf", ".docx", ".pptx", ".xls", ".xlsx", ".csv", ".txt", ".md", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp"];
export const DOCUMENT_FILE_ACCEPT = EXTENSIONS.join(",");

export const UNSUPPORTED_TYPE_MESSAGE =
  "This file type isn't supported. Supported types are PDF, Word, PowerPoint, Excel, CSV, text, Markdown, JSON, PNG, JPG, GIF and WebP.";
export const TOO_LARGE_MESSAGE = "A file can be at most 20 MB.";
export const EMPTY_FILE_MESSAGE = "The file is empty.";

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    // For file_exists and duplicate_file: the name of the file already uploaded.
    readonly existingName: string | null = null,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};

// The checks the server would refuse a file on before its bytes are read, run before uploading so a wrong file
// fails at once. The server still checks everything.
export function uploadProblem(file: { name: string; size: number }): { code: string; message: string } | null {
  if (!EXTENSIONS.includes(extensionOf(file.name))) return { code: "unsupported_file_type", message: UNSUPPORTED_TYPE_MESSAGE };
  if (file.size === 0) return { code: "file_unreadable", message: EMPTY_FILE_MESSAGE };
  if (file.size > MAX_DOCUMENT_FILE_BYTES) return { code: "file_too_large", message: TOO_LARGE_MESSAGE };
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const filesPath = (docId: string) => `/documents/${encodeURIComponent(docId)}/files`;

export function documentFileHref(docId: string, fileId: string): string {
  return `/api${filesPath(docId)}/${encodeURIComponent(fileId)}`;
}

export async function listDocumentFiles(docId: string): Promise<DocumentFile[]> {
  return (await apiRequest<{ files: DocumentFile[] }>(filesPath(docId))).files;
}

export async function removeDocumentFile(docId: string, fileId: string): Promise<DocumentFile[]> {
  return (await apiRequest<{ files: DocumentFile[] }>(`${filesPath(docId)}/${encodeURIComponent(fileId)}`, { method: "DELETE" })).files;
}

export interface UploadOptions {
  onConflict?: OnConflict;
  // The share of the request body sent so far, from 0 to 1.
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorFrom(body: unknown, status: number): UploadError {
  const parsed = errorFromBody(body, status);
  const details = isRecord(body) && isRecord(body.error) ? body.error.details : undefined;
  const existingName = isRecord(details) && typeof details.existing_name === "string" ? details.existing_name : null;
  return new UploadError(parsed.message, status, parsed.code, existingName);
}

// Uploads one file. Resolves with the server's answer when the file is stored; rejects with an UploadError
// carrying the refusal code (file_exists, duplicate_file, too_many_files, ...) and the server's message.
export function uploadDocumentFile(
  docId: string,
  file: File,
  options: UploadOptions = {},
  makeRequest: () => XMLHttpRequest = () => new XMLHttpRequest(),
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = makeRequest();
    xhr.open("POST", `/api${filesPath(docId)}`);
    xhr.setRequestHeader("Accept", "application/json");
    for (const [name, value] of Object.entries(authHeaders())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress?.(Math.min(1, event.loaded / event.total));
    };
    xhr.onload = () => {
      const body = parseJson(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300 && isRecord(body)) {
        const result = body as unknown as UploadResult;
        const refusal = result.refused?.[0];
        if (!result.uploaded?.length && refusal) reject(new UploadError(refusal.message, xhr.status, refusal.code));
        else resolve(result);
        return;
      }
      if (xhr.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
      reject(errorFrom(body, xhr.status));
    };
    xhr.onerror = () => reject(new UploadError("The upload failed. Check your connection and try again.", 0, "network_error"));
    xhr.onabort = () => reject(new UploadError("The upload was cancelled.", 0, "aborted"));
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    const form = new FormData();
    form.append("file", file, file.name);
    if (options.onConflict && options.onConflict !== "cancel") form.append("on_conflict", options.onConflict);
    xhr.send(form);
  });
}

// --- the upload queue ----------------------------------------------------------------------------------------------

export type UploadStatus = "waiting" | "uploading" | "done" | "failed" | "conflict";

export interface UploadItem {
  key: number;
  file: File;
  status: UploadStatus;
  progress: number;
  onConflict: OnConflict;
  message?: string;
  // The name the file was stored under, when keeping both renamed it.
  savedAs?: string;
}

// New rows for the files picked or dropped: the ones the server would refuse outright fail at once, the rest wait
// their turn.
export function queueFiles(files: File[], firstKey: number): UploadItem[] {
  return files.map((file, index) => {
    const problem = uploadProblem(file);
    return {
      key: firstKey + index,
      file,
      progress: 0,
      onConflict: "cancel",
      ...(problem ? { status: "failed", message: problem.message } : { status: "waiting" }),
    };
  });
}

// The next file to send: none while one is uploading, so uploads run one at a time.
export function nextUpload<T extends UploadItem>(items: T[]): T | null {
  if (items.some((item) => item.status === "uploading")) return null;
  return items.find((item) => item.status === "waiting") ?? null;
}
