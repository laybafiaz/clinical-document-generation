import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FilesPanel, UploadRow, type FilesPanelProps } from "@/components/DocumentFiles";
import type { DocumentFile, UploadItem } from "@/lib/client/documentFiles";

const noop = () => {};
const file: DocumentFile = {
  id: "f1",
  name: "protocol.docx",
  content_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  size: 2048,
  uploaded_by: "sarah.chen@example.com",
  uploaded_at: "2026-10-07T12:00:00.000Z",
};

const panel = (props: Partial<FilesPanelProps> = {}) =>
  renderToStaticMarkup(
    <FilesPanel
      docId="doc-1"
      canEdit
      files={[file]}
      loadError={null}
      actionError={null}
      uploads={[]}
      confirming={null}
      removing={null}
      onFiles={noop}
      onResolve={noop}
      onClearFinished={noop}
      onAskRemove={noop}
      onCancelRemove={noop}
      onRemove={noop}
      {...props}
    />
  );

const upload = (change: Partial<UploadItem>): UploadItem => ({
  key: 1,
  file: new File(["x".repeat(3000)], "notes.md"),
  status: "waiting",
  progress: 0,
  onConflict: "cancel",
  ...change,
});
const row = (change: Partial<UploadItem>) => renderToStaticMarkup(<UploadRow item={upload(change)} onResolve={noop} />);

describe("the document's Files dialog", () => {
  it("lets the author drop or pick several files, and view or remove each uploaded one", () => {
    const markup = panel();
    expect(markup).toContain("Drag files here, or");
    expect(markup).toContain(">Choose Files</button>");
    expect(markup).toMatch(/<input[^>]*type="file"[^>]*multiple=""[^>]*accept="\.pdf,\.docx,/);
    expect(markup).toContain("Up to 20 MB each, 25 files per document.");
    expect(markup).toContain("Uploaded files (1)");
    expect(markup).toContain("protocol.docx");
    expect(markup).toContain("2 KB · sarah.chen@example.com");
    expect(markup).toContain('href="/api/documents/doc-1/files/f1"');
    expect(markup).toContain(">Remove</button>");
    expect(markup).toContain("Generating from them is not available yet.");
  });

  it("shows a Business Administrator the files without upload or remove", () => {
    const markup = panel({ canEdit: false });
    expect(markup).toContain("Only its author can add or remove them.");
    expect(markup).not.toContain("Choose Files");
    expect(markup).not.toContain('type="file"');
    expect(markup).not.toContain(">Remove</button>");
    expect(markup).toContain(">View</a>");
  });

  it("confirms before removing, and reports a failure", () => {
    const confirming = panel({ confirming: "f1" });
    expect(confirming).toContain("Remove?");
    expect(confirming).toContain(">Keep</button>");
    expect(confirming).not.toContain(">View</a>");
    expect(panel({ confirming: "f1", removing: "f1" })).toContain("Removing…");
    expect(panel({ actionError: "File not found." })).toMatch(/role="alert"[^>]*>File not found\./);
  });

  it("says when the list is loading, empty or could not be read", () => {
    expect(panel({ files: null })).toContain("Loading…");
    expect(panel({ files: [] })).toContain("No files yet.");
    expect(panel({ files: null, loadError: "Document not found." })).toMatch(/role="alert"[^>]*>Document not found\./);
  });

  it("lists uploads, and offers to clear the finished ones", () => {
    expect(panel({ uploads: [upload({ status: "uploading", progress: 0.4 })] })).not.toContain("Clear Finished");
    const markup = panel({ uploads: [upload({ status: "done", progress: 1 }), upload({ key: 2, status: "waiting" })] });
    expect(markup).toContain("Uploads");
    expect(markup).toContain(">Clear Finished</button>");
  });
});

describe("an upload row", () => {
  it("shows a progress bar for each file as it goes", () => {
    expect(row({ status: "waiting" })).toContain("Waiting…");
    const uploading = row({ status: "uploading", progress: 0.42 });
    expect(uploading).toMatch(/role="progressbar"[^>]*aria-valuenow="42"/);
    expect(uploading).toContain("width:42%");
    expect(uploading).toContain("42%");
    expect(row({ status: "uploading", progress: 1 })).toContain("Checking the file…");
    expect(row({ status: "done", progress: 1 })).toMatch(/aria-valuenow="100"/);
    expect(row({ status: "done", progress: 1, savedAs: "notes-ab12.md" })).toContain("Uploaded as notes-ab12.md");
    expect(row({ status: "uploading" })).toContain("notes.md");
    expect(row({ status: "uploading" })).toContain("3 KB");
  });

  it("shows the server's message when a file is refused", () => {
    const failed = row({ status: "failed", message: "This file is already uploaded as protocol.docx." });
    expect(failed).toMatch(/role="alert"[^>]*>This file is already uploaded as protocol\.docx\./);
    expect(failed).not.toContain('role="progressbar"');
  });

  it("asks whether to replace or keep both when the name is taken", () => {
    const conflict = row({ status: "conflict", message: "A file with that name is already uploaded." });
    expect(conflict).toContain("A file named notes.md is already uploaded. Replace it, or keep both?");
    expect(conflict).toContain(">Replace</button>");
    expect(conflict).toContain(">Keep Both</button>");
    expect(conflict).toContain(">Cancel</button>");
  });
});
