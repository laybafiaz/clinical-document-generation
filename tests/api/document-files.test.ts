import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MAX_DOCUMENT_FILE_BYTES, MAX_DOCUMENT_FILES } from "@/server/documents/files";
import { store } from "@/lib/store";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { DELETE as deleteDocument } from "../../src/app/api/documents/[id]/route";
import { GET as listFiles, POST as uploadFiles } from "../../src/app/api/documents/[id]/files/route";
import { DELETE as removeFile, GET as downloadFile } from "../../src/app/api/documents/[id]/files/[fileId]/route";
import { testConfig } from "../support/env";
import { ORIGIN, request, seedRoster, withParams } from "../support/skills";

// Records every write and delete, in order, so a test can read the order the bucket saw.
class RecordingObjectStore extends MemoryObjectStore {
  readonly calls: string[] = [];
  override async writeBytes(key: string, data: Uint8Array, contentType: string): Promise<string> {
    this.calls.push(`write ${key}`);
    return super.writeBytes(key, data, contentType);
  }
  override async delete(key: string): Promise<void> {
    this.calls.push(`delete ${key}`);
    return super.delete(key);
  }
}

let deps: Deps;
let objects: RecordingObjectStore;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let docId: string;
let clock: Date | null = null;

const docx = (text: string) =>
  zipSync({ "word/document.xml": strToU8(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`) });

async function newDocument(cookie: string): Promise<string> {
  const created = await createDocument(request("/api/documents", "POST", cookie, { skillId: "csr", title: "Uploads", sourceIds: [], modelId: "mock" }));
  expect(created.status).toBe(201);
  return (await created.json()).doc.id;
}

beforeEach(async () => {
  clock = null;
  objects = new RecordingObjectStore();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects, now: () => clock ?? new Date() });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(SkillRecord.parse({ id: "csr", name: "CSR", owner: roster.maya.email, status: "published" }), [], { writeKind: "manual_save", createdBy: "" });
  docId = await newDocument(roster.cookie(roster.sarah));
});
afterEach(() => setDeps(undefined));

function upload(cookie: string, files: { name: string; data: Uint8Array | string }[], onConflict?: string, options: { id?: string; origin?: string } = {}) {
  const id = options.id ?? docId;
  const form = new FormData();
  for (const file of files) form.append("file", new File([typeof file.data === "string" ? file.data : new Uint8Array(file.data)], file.name));
  if (onConflict) form.append("on_conflict", onConflict);
  const req = new Request(`${ORIGIN}/api/documents/${encodeURIComponent(id)}/files`, { method: "POST", headers: { cookie, origin: options.origin ?? ORIGIN }, body: form });
  return uploadFiles(req, withParams({ id }));
}
const list = (cookie: string, id = docId) => listFiles(request(`/api/documents/${encodeURIComponent(id)}/files`, "GET", cookie), withParams({ id }));
const download = (cookie: string, fileId: string, id = docId) =>
  downloadFile(request(`/api/documents/${id}/files/${fileId}`, "GET", cookie), withParams({ id, fileId }));
function remove(cookie: string, fileId: string, options: { id?: string; origin?: string } = {}) {
  const id = options.id ?? docId;
  const req = new Request(`${ORIGIN}/api/documents/${id}/files/${fileId}`, { method: "DELETE", headers: { cookie, origin: options.origin ?? ORIGIN } });
  return removeFile(req, withParams({ id, fileId }));
}
// The keys under documents/ (the skill seeded beside them writes its own under skills/).
const keys = () => [...objects.objects.keys()].filter((key) => key.startsWith("documents/"));

describe("a document's uploaded files", () => {
  it("takes several files at once, lists them, serves one back and removes one", async () => {
    const sarah = roster.cookie(roster.sarah);
    const res = await upload(sarah, [
      { name: "protocol.docx", data: docx("Study ONC-401 enrolled 220 patients.") },
      { name: "notes.md", data: "# Notes\nPrimary endpoint: PFS." },
      { name: "figure.png", data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) },
    ]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.uploaded.map((f: { name: string }) => f.name)).toEqual(["protocol.docx", "notes.md", "figure.png"]);
    expect(body.refused).toEqual([]);
    expect(body.uploaded[0]).toMatchObject({ reading: "text", uploaded_by: roster.sarah.email });
    expect(body.uploaded[0].text_chars).toBeGreaterThan(10);
    expect(body.uploaded[2]).toMatchObject({ reading: "attachment", text_chars: 0, content_type: "image/png" });

    const listed = await (await list(sarah)).json();
    expect(listed.files).toHaveLength(3);

    const notes = listed.files.find((f: { name: string }) => f.name === "notes.md");
    const served = await download(sarah, notes.id);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("Primary endpoint: PFS.");

    const removed = await remove(sarah, notes.id);
    expect((await removed.json()).files.map((f: { name: string }) => f.name)).toEqual(["protocol.docx", "figure.png"]);
    expect((await (await list(sarah)).json()).files).toHaveLength(2);
  });

  it("refuses an unsupported type, an unreadable file and a file over the size limit", async () => {
    const sarah = roster.cookie(roster.sarah);
    const exe = await upload(sarah, [{ name: "tool.exe", data: "MZ" }]);
    expect([exe.status, (await exe.json()).error.code]).toEqual([415, "unsupported_file_type"]);

    const broken = await upload(sarah, [{ name: "broken.docx", data: "not a zip" }]);
    expect([broken.status, (await broken.json()).error.code]).toEqual([422, "file_unreadable"]);

    const big = await upload(sarah, [{ name: "big.pdf", data: new Uint8Array(MAX_DOCUMENT_FILE_BYTES + 1) }]);
    expect([big.status, (await big.json()).error.code]).toEqual([413, "file_too_large"]);

    expect((await (await list(sarah)).json()).files).toEqual([]);
  });

  it("keeps the good files of a mixed upload and reports the rest", async () => {
    const res = await upload(roster.cookie(roster.sarah), [
      { name: "ok.md", data: "fine" },
      { name: "bad.exe", data: "MZ" },
    ]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.uploaded.map((f: { name: string }) => f.name)).toEqual(["ok.md"]);
    expect(body.refused).toEqual([expect.objectContaining({ name: "bad.exe", code: "unsupported_file_type" })]);
  });

  it("asks before reusing a name, and refuses the same bytes under another name", async () => {
    const sarah = roster.cookie(roster.sarah);
    await upload(sarah, [{ name: "report.md", data: "version one" }]);

    const clash = await upload(sarah, [{ name: "report.md", data: "version two" }]);
    expect([clash.status, (await clash.json()).error.code]).toEqual([409, "file_exists"]);

    const kept = await (await upload(sarah, [{ name: "report.md", data: "version two" }], "keep")).json();
    expect(kept.uploaded[0].name).not.toBe("report.md");

    const replaced = await (await upload(sarah, [{ name: "report.md", data: "version three" }], "replace")).json();
    expect(replaced.files.filter((f: { name: string }) => f.name === "report.md")).toHaveLength(1);

    const copy = await upload(sarah, [{ name: "copy-of-report.md", data: "version three" }]);
    const error = (await copy.json()).error;
    expect([copy.status, error.code]).toEqual([409, "duplicate_file"]);
    expect(error.message).toContain("report.md");
  });

  it("is the author's: another author cannot see it, a Business Administrator can only read it", async () => {
    await upload(roster.cookie(roster.sarah), [{ name: "a.md", data: "a" }]);

    expect((await list(roster.cookie(roster.sam))).status).toBe(404);
    expect((await upload(roster.cookie(roster.sam), [{ name: "b.md", data: "b" }])).status).toBe(404);

    expect((await list(roster.cookie(roster.jordan))).status).toBe(200);
    expect((await upload(roster.cookie(roster.jordan), [{ name: "c.md", data: "c" }])).status).toBe(403);

    expect((await list(roster.cookie(roster.maya))).status).toBe(403);
  });
});

// A .docx whose central directory declares `declared` uncompressed bytes for a tiny entry.
function zipBomb(declared: number): Uint8Array {
  const zip = docx("small");
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let at = 0; at + 4 <= zip.byteLength; at++) {
    const signature = view.getUint32(at, true);
    if (signature === 0x04034b50) view.setUint32(at + 22, declared, true); // local file header
    if (signature === 0x02014b50) view.setUint32(at + 24, declared, true); // central directory header
  }
  return zip;
}

// New ids never repeat (#202), so these tests plant what an earlier occupant of an id would have left behind:
// every object under the first document's prefix is copied under the second's.
async function plantLeftovers(from: string, to: string): Promise<void> {
  for (const key of await objects.list(`documents/${from}/`)) {
    const data = await objects.readBytes(key);
    if (data) await objects.writeBytes(key.replace(`documents/${from}/`, `documents/${to}/`), data, "application/octet-stream");
  }
}

describe("a reused document id", () => {
  it("never shows another owner the files an earlier document under the same id left behind", async () => {
    store.docs.clear();
    const first = await newDocument(roster.cookie(roster.sarah));
    const uploaded = await (await upload(roster.cookie(roster.sarah), [{ name: "secret.md", data: "Sarah's protocol notes" }], undefined, { id: first })).json();
    const secret = uploaded.uploaded[0];

    const second = await newDocument(roster.cookie(roster.sam));
    await plantLeftovers(first, second);

    const listed = await list(roster.cookie(roster.sam), second);
    expect(listed.status).toBe(200);
    expect((await listed.json()).files).toEqual([]);
    const served = await download(roster.cookie(roster.sam), secret.id, second);
    expect([served.status, (await served.json()).error.code]).toEqual([404, "file_not_found"]);
    expect((await remove(roster.cookie(roster.sam), secret.id, { id: second })).status).toBe(404);
    // Nor does the earlier owner reach the id any more: it is Sam's document now.
    expect((await list(roster.cookie(roster.sarah), second)).status).toBe(404);
  });

  it("never shows the same owner files uploaded before the document was created", async () => {
    clock = new Date("2026-10-07T12:00:00.000Z");
    store.docs.clear();
    const sarah = roster.cookie(roster.sarah);
    const first = await newDocument(sarah);
    const old = (await (await upload(sarah, [{ name: "old.md", data: "from the first document" }], undefined, { id: first })).json()).uploaded[0];

    clock = new Date("2026-10-07T12:05:00.000Z");
    const second = await newDocument(sarah);
    await plantLeftovers(first, second);

    expect((await (await list(sarah, second)).json()).files).toEqual([]);
    expect((await download(sarah, old.id, second)).status).toBe(404);
    // The stale copy neither counts as a duplicate nor blocks its name.
    const again = await upload(sarah, [{ name: "old.md", data: "from the first document" }], undefined, { id: second });
    expect(again.status).toBe(200);
    expect((await (await list(sarah, second)).json()).files.map((f: { id: string }) => f.id)).not.toContain(old.id);
  });
});

describe("deleting a document", () => {
  it("deletes its uploads, and the file routes then refuse the id", async () => {
    const sarah = roster.cookie(roster.sarah);
    const file = (await (await upload(sarah, [{ name: "a.md", data: "a" }, { name: "b.png", data: new Uint8Array([1, 2, 3]) }])).json()).uploaded[0];
    expect(keys().some((key) => key.startsWith(`documents/${docId}/`))).toBe(true);

    const deleted = await deleteDocument(request(`/api/documents/${docId}`, "DELETE", sarah), { params: Promise.resolve({ id: docId }) });
    expect(deleted.status).toBe(200);
    expect(keys().filter((key) => key.startsWith(`documents/${docId}/`))).toEqual([]);

    expect((await list(sarah)).status).toBe(404);
    expect((await download(sarah, file.id)).status).toBe(404);
    expect((await upload(sarah, [{ name: "c.md", data: "c" }])).status).toBe(404);
    expect((await remove(sarah, file.id)).status).toBe(404);
    expect(keys().filter((key) => key.startsWith(`documents/${docId}/`))).toEqual([]);
  });
});

describe("the order of bucket writes", () => {
  it("stores under uploads/, not inputs/", async () => {
    await upload(roster.cookie(roster.sarah), [{ name: "a.md", data: "a" }]);
    expect(keys().sort()).toEqual([`documents/${docId}/uploads-meta/a.md.json`, `documents/${docId}/uploads/a.md`]);
  });

  it("removes a file's description before its bytes", async () => {
    const sarah = roster.cookie(roster.sarah);
    const file = (await (await upload(sarah, [{ name: "a.md", data: "a" }])).json()).uploaded[0];
    objects.calls.length = 0;
    expect((await remove(sarah, file.id)).status).toBe(200);
    expect(objects.calls).toEqual([`delete documents/${docId}/uploads-meta/a.md.json`, `delete documents/${docId}/uploads/a.md`]);
  });

  it("writes a renamed replacement before it deletes the old file", async () => {
    const sarah = roster.cookie(roster.sarah);
    const first = (await (await upload(sarah, [{ name: "report.md", data: "one" }])).json()).uploaded[0];
    objects.calls.length = 0;
    const replaced = await (await upload(sarah, [{ name: "Report.md", data: "two" }], "replace")).json();
    expect(replaced.files).toEqual([expect.objectContaining({ id: first.id, name: "Report.md" })]);
    expect(objects.calls).toEqual([
      `write documents/${docId}/uploads/Report.md`,
      `write documents/${docId}/uploads-meta/Report.md.json`,
      `delete documents/${docId}/uploads-meta/report.md.json`,
      `delete documents/${docId}/uploads/report.md`,
    ]);
  });
});

describe("refusals", () => {
  it("is 401 without a session", async () => {
    expect((await list("")).status).toBe(401);
    expect((await upload("", [{ name: "a.md", data: "a" }])).status).toBe(401);
    expect(keys()).toEqual([]);
  });

  it("refuses a cross-origin upload or removal", async () => {
    const sarah = roster.cookie(roster.sarah);
    const evil = "https://evil.example";
    const posted = await upload(sarah, [{ name: "a.md", data: "a" }], undefined, { origin: evil });
    expect([posted.status, (await posted.json()).error.code]).toEqual([403, "cross_origin"]);
    expect(keys()).toEqual([]);

    const file = (await (await upload(sarah, [{ name: "a.md", data: "a" }])).json()).uploaded[0];
    const removed = await remove(sarah, file.id, { origin: evil });
    expect([removed.status, (await removed.json()).error.code]).toEqual([403, "cross_origin"]);
    expect((await (await list(sarah)).json()).files).toHaveLength(1);
  });

  it("keeps a traversing file name inside the document's uploads, and refuses a traversing document id", async () => {
    const sarah = roster.cookie(roster.sarah);
    const before = new Map([...objects.objects].map(([key, value]) => [key, value.data.toString("utf8")]));
    const res = await upload(sarah, [{ name: "../../skills/csr/skill.md", data: "climb" }, { name: "..\\..\\evil.md", data: "climb too" }]);
    expect(res.status).toBe(200);
    const body = await res.json();
    for (const file of body.uploaded) expect(file.name).not.toMatch(/[\\/]|^\.\.?$/);
    const added = [...objects.objects.keys()].filter((key) => !before.has(key));
    expect(added.length).toBe(4);
    expect(added.every((key) => key.startsWith(`documents/${docId}/uploads/`) || key.startsWith(`documents/${docId}/uploads-meta/`))).toBe(true);
    for (const [key, text] of before) expect(objects.objects.get(key)?.data.toString("utf8")).toBe(text);

    for (const id of ["..", "../skills", "doc-1/../../skills"]) {
      expect((await list(sarah, id)).status).toBe(404);
      expect((await upload(sarah, [{ name: "x.md", data: "x" }], undefined, { id })).status).toBe(404);
    }
    expect(keys().every((key) => key.startsWith(`documents/${docId}/`))).toBe(true);
  });

  it(`refuses a file past the ${MAX_DOCUMENT_FILES}-file limit`, async () => {
    const sarah = roster.cookie(roster.sarah);
    const many = Array.from({ length: MAX_DOCUMENT_FILES }, (_, i) => ({ name: `f${i}.md`, data: `file ${i}` }));
    const full = await (await upload(sarah, many)).json();
    expect(full.uploaded).toHaveLength(MAX_DOCUMENT_FILES);
    const over = await upload(sarah, [{ name: "one-more.md", data: "one more" }]);
    expect([over.status, (await over.json()).error.code]).toEqual([422, "too_many_files"]);
  });

  it("is 404 for a file id the document does not have", async () => {
    const sarah = roster.cookie(roster.sarah);
    await upload(sarah, [{ name: "a.md", data: "a" }]);
    const served = await download(sarah, "nope");
    expect([served.status, (await served.json()).error.code]).toEqual([404, "file_not_found"]);
    const removed = await remove(sarah, "nope");
    expect([removed.status, (await removed.json()).error.code]).toEqual([404, "file_not_found"]);
  });

  it("lets a Business Administrator read a file but not remove it", async () => {
    const file = (await (await upload(roster.cookie(roster.sarah), [{ name: "a.md", data: "a" }])).json()).uploaded[0];
    expect((await download(roster.cookie(roster.jordan), file.id)).status).toBe(200);
    const removed = await remove(roster.cookie(roster.jordan), file.id);
    expect([removed.status, (await removed.json()).error.code]).toEqual([403, "forbidden"]);
    expect((await (await list(roster.cookie(roster.sarah))).json()).files).toHaveLength(1);
  });

  it("gives a persona without the documents pages the same 403 whether or not the id exists", async () => {
    const maya = roster.cookie(roster.maya);
    const known = await list(maya);
    const unknown = await list(maya, "doc-does-not-exist");
    expect([known.status, (await known.json()).error.code]).toEqual([403, "forbidden"]);
    expect([unknown.status, (await unknown.json()).error.code]).toEqual([403, "forbidden"]);
    expect((await download(maya, "nope", "doc-does-not-exist")).status).toBe(403);
  });

  it("rejects an unknown on_conflict with a 422", async () => {
    const res = await upload(roster.cookie(roster.sarah), [{ name: "a.md", data: "a" }], "overwrite");
    expect([res.status, (await res.json()).error.code]).toEqual([422, "invalid_request"]);
    expect(keys()).toEqual([]);
  });

  it("refuses a .docx that declares more than 100 MB uncompressed, before inflating it", async () => {
    const bomb = zipBomb(200 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(1024);
    const res = await upload(roster.cookie(roster.sarah), [{ name: "bomb.docx", data: bomb }]);
    expect([res.status, (await res.json()).error.code]).toEqual([413, "archive_too_large"]);
    expect(keys()).toEqual([]);
  });
});
