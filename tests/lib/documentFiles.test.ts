import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/client/backend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/backend")>()),
  authHeaders: () => ({ "X-CSRF-Token": "csrf-1" }),
}));

import {
  documentFileHref,
  EMPTY_FILE_MESSAGE,
  formatBytes,
  listDocumentFiles,
  MAX_DOCUMENT_FILE_BYTES,
  nextUpload,
  queueFiles,
  removeDocumentFile,
  TOO_LARGE_MESSAGE,
  UNSUPPORTED_TYPE_MESSAGE,
  uploadDocumentFile,
  UploadError,
  uploadProblem,
  type UploadItem,
} from "@/lib/client/documentFiles";

class FakeRequest {
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: FormData | null = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: FormData) {
    this.body = body;
  }
  abort() {
    this.onabort?.();
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
  }
}

function start(file: File, options: Parameters<typeof uploadDocumentFile>[2] = {}) {
  const xhr = new FakeRequest();
  const result = uploadDocumentFile("doc 1", file, options, () => xhr as unknown as XMLHttpRequest);
  return { xhr, result };
}

const stored = { id: "f1", name: "notes.md", content_type: "text/markdown", size: 4, uploaded_by: "sarah.chen@example.com", uploaded_at: "2026-10-07T12:00:00.000Z" };

afterEach(() => vi.unstubAllGlobals());

describe("uploadProblem", () => {
  it("refuses an unsupported type, an empty file and one over 20 MB before uploading", () => {
    expect(uploadProblem({ name: "tool.exe", size: 10 })).toEqual({ code: "unsupported_file_type", message: UNSUPPORTED_TYPE_MESSAGE });
    expect(uploadProblem({ name: "README", size: 10 })?.code).toBe("unsupported_file_type");
    expect(uploadProblem({ name: "notes.md", size: 0 })).toEqual({ code: "file_unreadable", message: EMPTY_FILE_MESSAGE });
    expect(uploadProblem({ name: "scan.PDF", size: MAX_DOCUMENT_FILE_BYTES + 1 })).toEqual({ code: "file_too_large", message: TOO_LARGE_MESSAGE });
  });

  it("lets every supported type through", () => {
    for (const name of ["a.pdf", "a.docx", "a.pptx", "a.xls", "a.xlsx", "a.csv", "a.txt", "a.md", "a.json", "a.png", "a.jpg", "a.JPEG", "a.gif", "a.webp"]) {
      expect(uploadProblem({ name, size: MAX_DOCUMENT_FILE_BYTES })).toBeNull();
    }
  });
});

describe("formatBytes", () => {
  it("reads as bytes, kilobytes or megabytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5.25 * 1024 * 1024)).toBe("5.3 MB");
  });
});

describe("the upload queue", () => {
  it("fails a file the server would refuse at once and queues the rest", () => {
    const items = queueFiles([new File(["x"], "a.md"), new File(["x"], "b.exe"), new File([], "c.txt")], 5);
    expect(items.map((item) => [item.key, item.status, item.onConflict])).toEqual([
      [5, "waiting", "cancel"],
      [6, "failed", "cancel"],
      [7, "failed", "cancel"],
    ]);
    expect(items[1].message).toBe(UNSUPPORTED_TYPE_MESSAGE);
  });

  it("sends one file at a time, in order", () => {
    const item = (key: number, status: UploadItem["status"]): UploadItem => ({ key, status, file: new File(["x"], `${key}.md`), progress: 0, onConflict: "cancel" });
    expect(nextUpload([item(1, "done"), item(2, "waiting"), item(3, "waiting")])?.key).toBe(2);
    expect(nextUpload([item(1, "uploading"), item(2, "waiting")])).toBeNull();
    expect(nextUpload([item(1, "conflict"), item(2, "failed")])).toBeNull();
  });
});

describe("uploadDocumentFile", () => {
  it("posts one file with the CSRF header and reports progress", async () => {
    const progress: number[] = [];
    const { xhr, result } = start(new File(["text"], "notes.md"), { onProgress: (p) => progress.push(p) });
    expect([xhr.method, xhr.url]).toEqual(["POST", "/api/documents/doc%201/files"]);
    expect(xhr.headers).toMatchObject({ "X-CSRF-Token": "csrf-1", Accept: "application/json" });
    expect((xhr.body?.get("file") as File).name).toBe("notes.md");
    expect(xhr.body?.has("on_conflict")).toBe(false);

    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 200 });
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 0, total: 0 });
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 200, total: 200 });
    xhr.respond(200, { files: [stored], uploaded: [stored], refused: [] });
    await expect(result).resolves.toEqual({ files: [stored], uploaded: [stored], refused: [] });
    expect(progress).toEqual([0.25, 1]);
  });

  it("sends the author's answer to a name in use", () => {
    expect(start(new File(["x"], "notes.md"), { onConflict: "replace" }).xhr.body?.get("on_conflict")).toBe("replace");
    expect(start(new File(["x"], "notes.md"), { onConflict: "keep" }).xhr.body?.get("on_conflict")).toBe("keep");
  });

  it("rejects with the refusal code, the server's message and the name already in use", async () => {
    const { xhr, result } = start(new File(["x"], "notes.md"));
    xhr.respond(409, {
      error: {
        code: "file_exists",
        message: "A file with that name is already uploaded. Replace it, keep both, or cancel.",
        details: { refused: [], existing_name: "notes.md" },
      },
    });
    const error = await result.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(UploadError);
    expect(error).toMatchObject({ status: 409, code: "file_exists", existingName: "notes.md" });
    expect((error as Error).message).toContain("Replace it, keep both, or cancel.");
  });

  it("treats a stored-nothing answer, a server error page and a lost connection as failures", async () => {
    const refused = start(new File(["x"], "a.md"));
    refused.xhr.respond(200, { files: [], uploaded: [], refused: [{ name: "a.md", code: "too_many_files", message: "A document takes at most 25 files." }] });
    await expect(refused.result).rejects.toMatchObject({ code: "too_many_files", message: "A document takes at most 25 files." });

    const html = start(new File(["x"], "a.md"));
    html.xhr.respond(502, "<html>Bad gateway</html>");
    await expect(html.result).rejects.toMatchObject({ status: 502, message: "Request failed (502)" });

    const offline = start(new File(["x"], "a.md"));
    offline.xhr.onerror?.();
    await expect(offline.result).rejects.toMatchObject({ code: "network_error" });
  });

  it("cancels the request when its signal aborts", async () => {
    const controller = new AbortController();
    const { result } = start(new File(["x"], "a.md"), { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: "aborted" });
  });
});

describe("listing and removing", () => {
  it("reads the list, removes a file, and links each file to its download", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      void init;
      return Response.json({ files: url.endsWith("/files") ? [stored] : [] });
    });
    vi.stubGlobal("fetch", fetch);
    await expect(listDocumentFiles("doc-1")).resolves.toEqual([stored]);
    await expect(removeDocumentFile("doc-1", "f/1")).resolves.toEqual([]);
    expect(fetch.mock.calls[0][0]).toBe("/api/documents/doc-1/files");
    expect(fetch.mock.calls[1][0]).toBe("/api/documents/doc-1/files/f%2F1");
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "DELETE" });
    expect(documentFileHref("doc 1", "f1")).toBe("/api/documents/doc%201/files/f1");
  });
});
