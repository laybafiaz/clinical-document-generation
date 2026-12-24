import { Readable } from "node:stream";
import type { Storage } from "@google-cloud/storage";
import { describe, expect, it } from "vitest";
import { GcsObjectStore, MemoryObjectStore, safeSegment } from "@/server/data/gcs";

// A Storage client whose every object reads as the stream given, recording what was asked for.
function storageServing(stream: Readable) {
  const asked: { bucket?: string; key?: string; options?: unknown } = {};
  const storage = {
    bucket: (bucket: string) => ({
      file: (key: string) => ({
        createReadStream: (options: unknown) => (Object.assign(asked, { bucket, key, options }), stream),
      }),
    }),
  } as unknown as Storage;
  return { storage, asked };
}

describe("MemoryObjectStore", () => {
  it("round-trips text and bytes, reports existence, and deletes idempotently", async () => {
    const store = new MemoryObjectStore("docgen-web-skills-test");
    expect(await store.exists("skills/s1/skill.md")).toBe(false);
    expect(await store.readText("skills/s1/skill.md")).toBeNull();
    const uri = await store.writeText("skills/s1/skill.md", "# Skill\n", "text/markdown; charset=utf-8");
    expect(uri).toBe("gs://docgen-web-skills-test/skills/s1/skill.md");
    expect(await store.readText("skills/s1/skill.md")).toBe("# Skill\n");
    await store.writeBytes("skills/s1/documents/a.pdf", new Uint8Array([1, 2, 3]), "application/pdf");
    expect([...(await store.readBytes("skills/s1/documents/a.pdf"))!]).toEqual([1, 2, 3]);
    expect(store.objects.get("skills/s1/documents/a.pdf")?.contentType).toBe("application/pdf");
    await store.delete("skills/s1/documents/a.pdf");
    await store.delete("skills/s1/documents/a.pdf");
    expect(await store.exists("skills/s1/documents/a.pdf")).toBe(false);
  });
  it("lists only the objects under a prefix and moves a prefix, removing the originals", async () => {
    const store = new MemoryObjectStore("b");
    await store.writeText("skills/old/skill.md", "a", "text/markdown");
    await store.writeText("skills/old/documents/x.md", "b", "text/markdown");
    await store.writeText("skills/older/skill.md", "c", "text/markdown");
    expect((await store.list("skills/old/")).sort()).toEqual(["skills/old/documents/x.md", "skills/old/skill.md"]);
    await store.movePrefix("skills/old/", "skills/new/");
    expect(await store.list("skills/old/")).toEqual([]);
    expect(await store.readText("skills/new/documents/x.md")).toBe("b");
    expect(await store.readText("skills/older/skill.md")).toBe("c");
    await store.movePrefix("skills/new/", "skills/new/"); // no-op
    expect((await store.list("skills/new/")).length).toBe(2);
  });
});

describe("a bounded read", () => {
  it("streams the object, CRC32C checked and not decompressed, and answers null when it is absent", async () => {
    const { storage, asked } = storageServing(Readable.from([Buffer.from("%PDF-"), Buffer.from("1.4")]));
    const read = await new GcsObjectStore(storage, "evidence").readBounded("documents/a/source.pdf", 8, 25_000);
    expect(read?.toString()).toBe("%PDF-1.4");
    expect(asked).toEqual({
      bucket: "evidence",
      key: "documents/a/source.pdf",
      options: { validation: "crc32c", decompress: false },
    });
    const missing = new Readable({
      read() {
        this.destroy(Object.assign(new Error("No such object"), { code: 404 }));
      },
    });
    const store = new GcsObjectStore(storageServing(missing).storage, "evidence");
    expect(await store.readBounded("gone.png", 8, 25_000)).toBeNull();
  });
  it("stops downloads above the limit even when no metadata length was supplied", async () => {
    const stream = Readable.from([Buffer.from("12345"), Buffer.from("67890")]);
    const store = new GcsObjectStore(storageServing(stream).storage, "evidence");
    await expect(store.readBounded("a.pdf", 8, 25_000)).rejects.toMatchObject({ status: 413, code: "asset_too_large" });
    expect(stream.destroyed).toBe(true);
    expect(stream.readableEnded).toBe(false);
  });
  it("destroys a download that outlives its deadline and answers 504", async () => {
    const stalled = new Readable({ read() {} });
    const store = new GcsObjectStore(storageServing(stalled).storage, "evidence");
    await expect(store.readBounded("a.pdf", 8, 20)).rejects.toMatchObject({
      status: 504,
      code: "asset_timeout",
      message: "The file download timed out.",
    });
    expect(stalled.destroyed).toBe(true);
  });
  it("keeps the same contract in memory", async () => {
    const store = new MemoryObjectStore("evidence");
    await store.writeBytes("a.png", Buffer.from("12345678"), "image/png");
    expect((await store.readBounded("a.png", 8, 25_000))?.toString()).toBe("12345678");
    await expect(store.readBounded("a.png", 7, 25_000)).rejects.toMatchObject({ status: 413, code: "asset_too_large" });
    expect(await store.readBounded("b.png", 8, 25_000)).toBeNull();
  });
});

describe("safeSegment", () => {
  it("keeps ordinary ids and file names and refuses path tricks", () => {
    expect(safeSegment("qcs-document-version-1")).toBe("qcs-document-version-1");
    expect(safeSegment("Dose Table v2.pdf")).toBe("Dose Table v2.pdf");
    for (const bad of ["", ".", "..", "a/b", "a\\b"]) expect(() => safeSegment(bad)).toThrow(/invalid_path|path/i);
  });
});
