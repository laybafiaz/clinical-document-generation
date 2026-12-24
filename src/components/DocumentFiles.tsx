"use client";

import { useRef, useState, type DragEvent } from "react";
import { useAuth } from "@/contexts/AuthContext";
import {
  DOCUMENT_FILE_ACCEPT,
  documentFileHref,
  formatBytes,
  listDocumentFiles,
  nextUpload,
  queueFiles,
  removeDocumentFile,
  uploadDocumentFile,
  UploadError,
  type DocumentFile,
  type OnConflict,
  type UploadItem,
} from "@/lib/client/documentFiles";
import { SkillDialog } from "./SkillDialog";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sameEmail = (a?: string, b?: string) => Boolean(a && b) && a!.trim().toLowerCase() === b!.trim().toLowerCase();

type QueuedUpload = UploadItem & { docId: string };

const settled = (item: UploadItem) => item.status === "done" || item.status === "failed";

export interface DocumentFilesState {
  canEdit: boolean;
  canView: boolean;
  files: DocumentFile[] | null;
  loadError: string | null;
  actionError: string | null;
  uploads: UploadItem[];
  confirming: string | null;
  removing: string | null;
  load: () => void;
  addFiles: (files: File[]) => void;
  resolveConflict: (item: UploadItem, choice: OnConflict) => void;
  dismiss: (item: UploadItem) => void;
  clearFinished: () => void;
  askRemove: (file: DocumentFile) => void;
  cancelRemove: () => void;
  remove: (file: DocumentFile) => void;
}

// A document's input files and the upload queue, behind the document chat's add button and the dialog it opens.
// The document's author adds and removes files; a Business Administrator only views them. Each upload remembers
// its document, so one started before switching documents still lands on the right one.
export function useDocumentFiles(docId: string | undefined, owner?: string): DocumentFilesState {
  const { user, can } = useAuth();
  const canEdit = Boolean(docId && user && can("docgen.create") && sameEmail(owner, user.email));
  const canView = canEdit || Boolean(docId && user?.persona === "business-admin");

  const [listed, setListed] = useState<{ docId: string; files: DocumentFile[] } | null>(null);
  const [loadError, setLoadError] = useState<{ docId: string; message: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [queued, setQueued] = useState<QueuedUpload[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  // The queue as the upload callbacks read it; state alone would be stale inside them.
  const queue = useRef<QueuedUpload[]>([]);
  const nextKey = useRef(1);

  function commit(next: QueuedUpload[]) {
    queue.current = next;
    setQueued(next);
  }

  const patch = (key: number, change: Partial<UploadItem>) =>
    commit(queue.current.map((item) => (item.key === key ? { ...item, ...change } : item)));

  // Sends the next waiting file, one at a time, and moves on when it settles.
  function pump() {
    const item = nextUpload(queue.current);
    if (!item) return;
    patch(item.key, { status: "uploading", progress: 0, message: undefined });
    uploadDocumentFile(item.docId, item.file, { onConflict: item.onConflict, onProgress: (progress) => patch(item.key, { progress }) })
      .then((result) => {
        setListed({ docId: item.docId, files: result.files });
        const stored = result.uploaded[0];
        patch(item.key, { status: "done", progress: 1, ...(stored && stored.name !== item.file.name ? { savedAs: stored.name } : {}) });
      })
      .catch((err) => {
        const conflict = err instanceof UploadError && err.code === "file_exists";
        patch(item.key, { status: conflict ? "conflict" : "failed", message: message(err) });
      })
      .finally(pump);
  }

  function load() {
    if (!docId) return;
    setLoadError(null);
    setActionError(null);
    listDocumentFiles(docId)
      .then((files) => setListed({ docId, files }))
      .catch((err) => setLoadError({ docId, message: message(err) }));
  }

  function addFiles(picked: File[]) {
    if (!docId || !canEdit || !picked.length) return;
    const added = queueFiles(picked, nextKey.current).map((item) => ({ ...item, docId }));
    nextKey.current += added.length;
    commit([...queue.current, ...added]);
    pump();
  }

  function resolveConflict(item: UploadItem, choice: OnConflict) {
    if (choice === "cancel") {
      commit(queue.current.filter((other) => other.key !== item.key));
      return;
    }
    patch(item.key, { status: "waiting", onConflict: choice, progress: 0, message: undefined });
    pump();
  }

  async function remove(file: DocumentFile) {
    if (!docId) return;
    setRemoving(file.id);
    setActionError(null);
    try {
      setListed({ docId, files: await removeDocumentFile(docId, file.id) });
    } catch (err) {
      setActionError(message(err));
    } finally {
      setRemoving(null);
      setConfirming(null);
    }
  }

  return {
    canEdit,
    canView,
    files: listed && listed.docId === docId ? listed.files : null,
    loadError: loadError && loadError.docId === docId ? loadError.message : null,
    actionError,
    uploads: queued.filter((item) => item.docId === docId),
    confirming,
    removing,
    load,
    addFiles,
    resolveConflict,
    dismiss: (item) => commit(queue.current.filter((other) => other.key !== item.key || !settled(other))),
    clearFinished: () => commit(queue.current.filter((item) => item.docId !== docId || !settled(item))),
    askRemove: (file) => setConfirming(file.id),
    cancelRemove: () => setConfirming(null),
    remove: (file) => void remove(file),
  };
}

// The dialog the document chat's add button opens. Uploads keep running with it closed.
export function DocumentFilesDialog({ docId, state, onClose }: { docId: string; state: DocumentFilesState; onClose: () => void }) {
  return (
    <SkillDialog title="Source files" eyebrow="This document" labelledBy="document-files-title" onClose={onClose}>
      <FilesPanel
        docId={docId}
        canEdit={state.canEdit}
        files={state.files}
        loadError={state.loadError}
        actionError={state.actionError}
        uploads={state.uploads}
        confirming={state.confirming}
        removing={state.removing}
        onFiles={state.addFiles}
        onResolve={state.resolveConflict}
        onClearFinished={state.clearFinished}
        onAskRemove={state.askRemove}
        onCancelRemove={state.cancelRemove}
        onRemove={state.remove}
      />
    </SkillDialog>
  );
}

export interface FilesPanelProps {
  docId: string;
  canEdit: boolean;
  files: DocumentFile[] | null;
  loadError: string | null;
  actionError: string | null;
  uploads: UploadItem[];
  confirming: string | null;
  removing: string | null;
  onFiles: (files: File[]) => void;
  onResolve: (item: UploadItem, choice: OnConflict) => void;
  onClearFinished: () => void;
  onAskRemove: (file: DocumentFile) => void;
  onCancelRemove: () => void;
  onRemove: (file: DocumentFile) => void;
}

export function FilesPanel(props: FilesPanelProps) {
  const { docId, canEdit, files, loadError, actionError, uploads, confirming, removing } = props;
  const finished = uploads.some((item) => item.status === "done" || item.status === "failed");

  // A file dropped beside the drop zone would otherwise make the browser open it and leave the page.
  const swallow = (event: DragEvent) => event.preventDefault();

  return (
    <div className="space-y-4 px-6 py-4" onDragOver={swallow} onDrop={swallow}>
      {canEdit ? (
        <DropZone onFiles={props.onFiles} />
      ) : (
        <p className="text-[12.5px] leading-relaxed text-muted">You can view this document&apos;s files. Only its author can add or remove them.</p>
      )}

      {uploads.length > 0 && (
        <section aria-label="Uploads" className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Uploads</p>
            {finished && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={props.onClearFinished}>
                Clear Finished
              </button>
            )}
          </div>
          <ul className="space-y-2">
            {uploads.map((item) => (
              <UploadRow key={item.key} item={item} onResolve={props.onResolve} />
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Uploaded files" className="space-y-2">
        <p className="eyebrow">Uploaded files{files ? ` (${files.length})` : ""}</p>
        {loadError ? (
          <p className="text-[12.5px] text-status-author" role="alert">
            {loadError}
          </p>
        ) : !files ? (
          <p className="text-[12.5px] text-muted">Loading…</p>
        ) : !files.length ? (
          <p className="text-[12.5px] text-muted">No files yet.</p>
        ) : (
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {files.map((file) => (
              <li key={file.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium" title={file.name}>
                    {file.name}
                  </p>
                  <p className="truncate text-[11.5px] text-muted">
                    {formatBytes(file.size)} · {file.uploaded_by} · {new Date(file.uploaded_at).toLocaleString()}
                  </p>
                </div>
                {confirming === file.id ? (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="text-[12px]">Remove?</span>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={removing === file.id} onClick={() => props.onRemove(file)}>
                      {removing === file.id ? "Removing…" : "Remove"}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={removing === file.id} onClick={props.onCancelRemove}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <a className="btn btn-ghost btn-sm" href={documentFileHref(docId, file.id)} target="_blank" rel="noopener noreferrer">
                      View
                    </a>
                    {canEdit && (
                      <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(removing)} onClick={() => props.onAskRemove(file)}>
                        Remove
                      </button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {actionError && (
          <p className="text-[12.5px] text-status-author" role="alert">
            {actionError}
          </p>
        )}
      </section>

      <p className="text-[11.5px] leading-snug text-muted">Files are kept with this document. Generating from them is not available yet.</p>
    </div>
  );
}

function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    onFiles(Array.from(event.dataTransfer.files));
  };
  return (
    <div
      className={`rounded-xl border border-dashed px-4 py-6 text-center ${over ? "border-accent bg-accent/5" : "border-hairline"}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <p className="text-[13px]">Drag files here, or</p>
      <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => input.current?.click()}>
        Choose Files
      </button>
      <label className="sr-only" htmlFor="documentFilesInput">
        Choose files to upload
      </label>
      <input
        id="documentFilesInput"
        ref={input}
        type="file"
        multiple
        accept={DOCUMENT_FILE_ACCEPT}
        className="sr-only"
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <p className="mt-2 text-[11.5px] leading-snug text-muted">
        PDF, Word, PowerPoint, Excel, CSV, text, Markdown, JSON or images. Up to 20 MB each, 25 files per document.
      </p>
    </div>
  );
}

export function UploadRow({ item, onResolve }: { item: UploadItem; onResolve: (item: UploadItem, choice: OnConflict) => void }) {
  const pct = Math.round(item.progress * 100);
  const status =
    item.status === "waiting"
      ? "Waiting…"
      : item.status === "uploading"
        ? pct < 100
          ? `${pct}%`
          : "Checking the file…"
        : item.status === "done"
          ? item.savedAs
            ? `Uploaded as ${item.savedAs}`
            : "Uploaded"
          : null;
  return (
    <li className="rounded-lg border border-hairline px-3 py-2">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-[13px]" title={item.file.name}>
          {item.file.name}
        </p>
        <span className="shrink-0 font-mono text-[11px] text-muted">{formatBytes(item.file.size)}</span>
      </div>
      {(item.status === "waiting" || item.status === "uploading" || item.status === "done") && (
        <div
          className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hairline"
          role="progressbar"
          aria-label={`Upload of ${item.file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={item.status === "done" ? 100 : pct}
        >
          <div
            className={`h-full rounded-full ${item.status === "done" ? "bg-status-filled" : "bg-accent"}`}
            style={{ width: `${item.status === "done" ? 100 : pct}%` }}
          />
        </div>
      )}
      {status && <p className={`mt-1 text-[11.5px] ${item.status === "done" ? "text-status-filled" : "text-muted"}`}>{status}</p>}
      {item.status === "failed" && (
        <p className="mt-1 text-[12px] leading-snug text-status-author" role="alert">
          {item.message}
        </p>
      )}
      {item.status === "conflict" && (
        <div className="mt-1.5">
          <p className="text-[12px] leading-snug">A file named {item.file.name} is already uploaded. Replace it, or keep both?</p>
          <div className="mt-1.5 flex gap-1.5">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onResolve(item, "replace")}>
              Replace
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onResolve(item, "keep")}>
              Keep Both
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onResolve(item, "cancel")}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
