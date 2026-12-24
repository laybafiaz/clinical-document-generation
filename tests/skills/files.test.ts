import { describe, expect, it, vi } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps } from "@/server/deps";
import { addFile, contentTypeFor, groundedOn, removeFile, sourceIdFor } from "@/server/skills/files";
import * as lifecycle from "@/server/skills/lifecycle";
import { visibleToTester } from "@/server/skills/access";
import { SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";

const skill = SkillRecord.parse({ id: "s1", name: "S1", owner: "maya.patel@example.com" });
const bytes = new TextEncoder().encode("pdf bytes");
const input = (over: Record<string, unknown> = {}) => ({ filename: "USPI Final.PDF", data: bytes, kind: "reference", stage: "creation", uploadedBy: "maya.patel@example.com", onConflict: "cancel", ...over });
const code = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { status: number; code: string; message: string }) => [e.status, e.code, e.message]);

describe("skill files", () => {
  it("stores a safe name, the extension as content_type, the object with a real MIME type, and the size", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const next = await addFile(deps, skill, input());
    expect(next.files[0]).toMatchObject({ name: "USPI Final.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 9, uploaded_by: "maya.patel@example.com" });
    expect(next.files[0].id).toMatch(/^[0-9a-f]{8}$/);
    expect((deps.objects as MemoryObjectStore).objects.get("skills/s1/documents/USPI Final.pdf")?.contentType).toBe("application/pdf");
    expect(contentTypeFor("x.docx")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(contentTypeFor("x.unknownext")).toBe("application/octet-stream");
    expect(await code(addFile(deps, skill, input({ filename: "setup.exe" })))).toEqual([415, "unsupported_file_type", "File type is not supported. Accepted types: .csv, .docx, .gif, .jpeg, .jpg, .json, .md, .mov, .mp4, .pdf, .png, .pptx, .webm, .webp, .xls, .xlsx"]);
  });
  it("takes a file of exactly 25 MB and refuses a larger one with the limit in the message", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const limit = 25 * 1024 * 1024;
    expect((await addFile(deps, skill, input({ data: new Uint8Array(limit) }))).files[0].size).toBe(limit);
    expect(await code(addFile(deps, skill, input({ filename: "big.pdf", data: new Uint8Array(limit + 1) })))).toEqual([413, "file_too_large", "A file can be at most 25 MB."]);
    expect((deps.objects as MemoryObjectStore).objects.has("skills/s1/documents/big.pdf")).toBe(false);
  });
  it("cancels, keeps both, or replaces a same-named file", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const one = await addFile(deps, skill, input());
    expect(await code(addFile(deps, one, input({ filename: "uspi final.pdf" })))).toEqual([409, "file_exists", "A file with that name already exists. Replace it, keep both, or cancel."]);
    expect(await code(addFile(deps, one, input({ onConflict: "weird" })))).toEqual([409, "file_exists", "A file with that name already exists. Replace it, keep both, or cancel."]);
    const kept = await addFile(deps, one, input({ onConflict: "keep" }));
    expect(kept.files).toHaveLength(2);
    expect(kept.files[1].name).toMatch(/^USPI Final-[0-9a-f]{4}\.pdf$/);
    const replaced = await addFile(deps, one, input({ filename: "uspi final.pdf", onConflict: "replace", data: new Uint8Array(3) }));
    expect(replaced.files).toHaveLength(1);
    expect(replaced.files[0]).toMatchObject({ name: "uspi final.pdf", size: 3 });
    expect(await deps.objects.exists("skills/s1/documents/USPI Final.pdf")).toBe(false); // the differently-cased object was removed
  });
  it("loops past a colliding keep suffix to find a name none of the existing files use", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const withTaken = { ...(await addFile(deps, skill, input())) };
    // Pre-occupy the suffix the first token() call will produce, forcing the
    // keep loop to retry rather than accept a name a sibling file already has.
    withTaken.files = [...withTaken.files, { id: "f2", name: "USPI Final-aaaa.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 1, uploaded_by: "maya.patel@example.com" }];
    const spy = vi.spyOn(lifecycle, "token");
    spy.mockReturnValueOnce("aaaa");
    const kept = await addFile(deps, withTaken, input({ onConflict: "keep" }));
    spy.mockRestore();
    expect(kept.files).toHaveLength(3);
    const names = kept.files.map((f) => f.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length); // every stored name is distinct
    expect(kept.files[2].name).not.toBe("USPI Final-aaaa.pdf");
    expect(kept.files[2].name).toMatch(/^USPI Final-[0-9a-f]{4}\.pdf$/);
  });
  it("refuses to replace or remove a file a document is grounded on, and removes otherwise", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const one = await addFile(deps, skill, input());
    await deps.db.insert("document_versions", { id: "d1", title: "D", kicker: "", type: "T", skill_id: "s1", skill_version: "1", status: "draft", version: 0.1, access: "a", owner: "x", updated_label: "", read_only: false, bootstrapped: false, audit: "[]", source_ids: JSON.stringify([sourceIdFor("s1", "USPI Final.pdf")]), doc_gs_uri: null, written_at: new Date(1) },
      { id: "STRING", title: "STRING", kicker: "STRING", type: "STRING", skill_id: "STRING", skill_version: "STRING", status: "STRING", version: "FLOAT64", access: "STRING", owner: "STRING", updated_label: "STRING", read_only: "BOOL", bootstrapped: "BOOL", audit: "JSON", source_ids: "JSON", doc_gs_uri: "STRING", written_at: "TIMESTAMP" });
    expect(await groundedOn(deps, "s1", "USPI Final.pdf")).toBe(1);
    expect(await code(addFile(deps, one, input({ onConflict: "replace" })))).toEqual([409, "file_grounds_documents", "1 document(s) are grounded on this file, so it cannot be replaced without changing the evidence behind their citations. Upload the revised file under a new name instead."]);
    expect(await code(removeFile(deps, one, one.files[0].id))).toEqual([409, "file_grounds_documents", "1 document(s) are grounded on this file, so it cannot be removed without changing the evidence behind their citations. Upload the revised file under a new name instead."]);
    const free = await addFile(deps, one, input({ filename: "notes.md" }));
    const removed = await removeFile(deps, free, free.files[1].id);
    expect(removed.files.map((f) => f.name)).toEqual(["USPI Final.pdf"]);
    expect(await deps.objects.exists("skills/s1/documents/notes.md")).toBe(false);
    expect(await code(removeFile(deps, free, "nope"))).toEqual([404, "file_not_found", "File not found."]);
  });

  describe("tester uploads", () => {
    const tester = "sarah.chen@example.com";
    const creatorBytes = new TextEncoder().encode("creator bytes");
    const testerBytes = new TextEncoder().encode("tester bytes");
    const asTester = (over: Record<string, unknown> = {}) => input({ filename: "Protocol.pdf", data: testerBytes, kind: "test-input", stage: "testing", uploadedBy: tester, testerEmail: tester, ...over });
    const creatorFile = (deps: ReturnType<typeof makeDeps>, over: Record<string, unknown> = {}) => addFile(deps, skill, input({ filename: "Protocol.pdf", data: creatorBytes, ...over }));
    const stored = (deps: ReturnType<typeof makeDeps>, name: string) => (deps.objects as MemoryObjectStore).objects.get(`skills/s1/documents/${name}`)?.data;

    it("stores a name that collides only with a creator file under a distinct name and leaves the creator's bytes alone", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const withCreator = await creatorFile(deps);
      const next = await addFile(deps, withCreator, asTester());
      expect(next.files).toHaveLength(2);
      const own = next.files.find((f) => f.uploaded_by === tester)!;
      expect(own.name).toMatch(/^Protocol-[0-9a-f]{4}\.pdf$/);
      expect(Array.from(stored(deps, "Protocol.pdf") ?? [])).toEqual(Array.from(creatorBytes));
      expect(Array.from(stored(deps, own.name) ?? [])).toEqual(Array.from(testerBytes));
      expect(visibleToTester(next.files[0], tester)).toBe(false);
      expect(next.files.filter((f) => visibleToTester(f, tester)).map((f) => f.uploaded_by)).toEqual([tester]);
    });
    it("lets a tester upload first and the creator then upload the same name by keeping both", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const testerFirst = await addFile(deps, skill, asTester());
      const next = await addFile(deps, testerFirst, input({ filename: "Protocol.pdf", data: creatorBytes, onConflict: "keep" }));
      expect(next.files).toHaveLength(2);
      expect(new Set(next.files.map((f) => f.name.toLowerCase())).size).toBe(2);
      expect(Array.from(stored(deps, "Protocol.pdf") ?? [])).toEqual(Array.from(testerBytes));
    });
    it("still refuses a tester's own duplicate with file_exists and replaces it on request", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const one = await addFile(deps, skill, asTester());
      expect(await code(addFile(deps, one, asTester()))).toEqual([409, "file_exists", "A file with that name already exists. Replace it, keep both, or cancel."]);
      const replaced = await addFile(deps, one, asTester({ onConflict: "replace", data: new Uint8Array(3) }));
      expect(replaced.files).toHaveLength(1);
      expect(replaced.files[0]).toMatchObject({ name: "Protocol.pdf", size: 3, uploaded_by: tester });
    });
    it("refuses a tester's replace of a creator file and keeps the creator's bytes", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const withCreator = await creatorFile(deps, { kind: "reference", stage: "testing" });
      expect(await code(addFile(deps, withCreator, asTester({ kind: "reference", onConflict: "replace" })))).toEqual([403, "file_not_yours", "A tester can replace only a file they uploaded themselves. Keep both or cancel."]);
      // A creator file the tester cannot see is not a conflict, so replace is not a way to reach it either.
      const hidden = await creatorFile(deps, { kind: "test-input", stage: "testing" });
      const next = await addFile(deps, hidden, asTester({ onConflict: "replace" }));
      expect(next.files).toHaveLength(2);
      expect(Array.from(stored(deps, "Protocol.pdf") ?? [])).toEqual(Array.from(creatorBytes));
    });
    it("stores a tester's cancel upload under a suffixed name when it collides with a visible creator file", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const withCreator = await creatorFile(deps, { kind: "reference", stage: "testing" });
      expect(visibleToTester(withCreator.files[0], tester)).toBe(true);
      const next = await addFile(deps, withCreator, asTester({ kind: "reference", onConflict: "cancel" }));
      expect(next.files).toHaveLength(2);
      expect(next.files[1].name).toMatch(/^Protocol-[0-9a-f]{4}\.pdf$/);
      expect(Array.from(stored(deps, "Protocol.pdf") ?? [])).toEqual(Array.from(creatorBytes));
    });
    it("keeps the owner's full conflict rules when the owner is also a tester", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const other = await addFile(deps, skill, asTester({ uploadedBy: "alex.kim@example.com", testerEmail: "alex.kim@example.com" }));
      const replaced = await addFile(deps, other, input({ filename: "Protocol.pdf", kind: "test-input", stage: "testing", onConflict: "replace", data: new Uint8Array(3) }));
      expect(replaced.files).toHaveLength(1);
      expect(replaced.files[0]).toMatchObject({ name: "Protocol.pdf", size: 3, uploaded_by: "maya.patel@example.com" });
    });
    it("leaves the creator's own replace of their file unchanged", async () => {
      const deps = makeDeps(testConfig(), new MemoryDatabase());
      const one = await creatorFile(deps);
      const replaced = await addFile(deps, one, input({ filename: "Protocol.pdf", onConflict: "replace", data: new Uint8Array(3) }));
      expect(replaced.files).toHaveLength(1);
      expect(replaced.files[0]).toMatchObject({ name: "Protocol.pdf", size: 3 });
    });
  });
});
