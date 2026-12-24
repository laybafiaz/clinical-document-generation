import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { DocumentsStore } from "@/server/documents/store";

const types = { id: "STRING", title: "STRING", kicker: "STRING", type: "STRING", skill_id: "STRING", skill_version: "STRING", status: "STRING", version: "FLOAT64", access: "STRING", owner: "STRING", updated_label: "STRING", read_only: "BOOL", bootstrapped: "BOOL", audit: "JSON", source_ids: "JSON", doc_gs_uri: "STRING", written_at: "TIMESTAMP" } as const;
const row = (over: Record<string, unknown>) => ({ id: "d1", title: "Doc", kicker: "DocGen · S", type: "SRD", skill_id: "s1", skill_version: "1.0", status: "draft", version: 0.1, access: "Project team", owner: "Sarah.Chen@example.com", updated_label: "today", read_only: false, bootstrapped: false, audit: JSON.stringify([{ at: "Today 10:42", at_iso: "2026-10-01T10:42:00+00:00", who: "Sarah Chen", action: "Created" }]), source_ids: JSON.stringify(["upload:s1:uspi.pdf"]), doc_gs_uri: null, written_at: new Date(1), ...over });

describe("DocumentsStore", () => {
  it("reads current documents, parses the JSON columns, drops tombstones and scopes by owner", async () => {
    const db = new MemoryDatabase();
    await db.insert("document_versions", row({}), types);
    await db.insert("document_versions", row({ status: "review", version: 1.4, written_at: new Date(2) }), types);
    await db.insert("document_versions", row({ id: "d2", owner: "other@example.com", skill_id: "", bootstrapped: true, written_at: new Date(3) }), types);
    await db.insert("document_versions", row({ id: "d3", status: "deleted", written_at: new Date(4) }), types);
    await db.insert("document_versions", row({ id: "d4", read_only: true, skill_id: "", written_at: new Date(5) }), types);
    const store = new DocumentsStore(db);
    const all = await store.list();
    expect(all.map((d) => [d.id, d.status, d.version])).toEqual([["d1", "review", 1.4], ["d2", "draft", 0.1], ["d4", "draft", 0.1]]);
    expect(all[0].audit).toEqual([{ at: "Today 10:42", at_iso: "2026-10-01T10:42:00+00:00", who: "Sarah Chen", action: "Created" }]);
    expect(all[0].source_ids).toEqual(["upload:s1:uspi.pdf"]);
    expect((await store.ownedBy("sarah.chen@EXAMPLE.com")).map((d) => d.id)).toEqual(["d1", "d4"]);
    expect((await store.generated()).map((d) => d.id)).toEqual(["d1", "d2"]); // not read-only, and from a skill or bootstrapped
  });

  it("counts a deleted document's id as used, though currentOf hides it", async () => {
    const db = new MemoryDatabase();
    await db.insert("document_versions", row({ id: "doc-0a1b2c3d4e5f" }), types);
    await db.insert("document_versions", row({ id: "doc-0a1b2c3d4e5f", status: "deleted", written_at: new Date(2) }), types);
    const store = new DocumentsStore(db);
    expect(await store.currentOf("doc-0a1b2c3d4e5f")).toBeUndefined();
    expect(await store.used("doc-0a1b2c3d4e5f")).toBe(true);
    expect(await store.used("doc-ffffffffffff")).toBe(false);
  });

  it("appends a document row that the next read returns", async () => {
    const db = new MemoryDatabase();
    const store = new DocumentsStore(db);
    await store.record(
      {
        id: "doc-1",
        title: "Week 40",
        kicker: "DocGen",
        type: "Document",
        skill_id: "s1",
        skill_version: "1",
        status: "draft",
        version: 0.1,
        access: "Project team",
        owner: "sarah.chen@example.com",
        updated_label: "Created",
        read_only: false,
        bootstrapped: false,
        audit: [{ at: "Created", at_iso: "2026-10-02T12:00:00.000Z", who: "Sarah Chen", action: "Created" }],
        source_ids: ["protocol"],
        doc_gs_uri: "",
      },
      new Date("2026-10-02T12:00:00.000Z"),
    );
    const saved = await store.ownedBy("sarah.chen@example.com");
    expect(saved.map((document) => document.title)).toEqual(["Week 40"]);
    expect(saved[0]?.audit[0]?.action).toBe("Created");
  });

  it("refuses a write when the current written_at is no longer the one the caller read", async () => {
    const db = new MemoryDatabase();
    const store = new DocumentsStore(db);
    const first = new Date("2026-10-02T12:00:00.000Z");
    const document = {
      id: "doc-1",
      title: "Week 40",
      kicker: "DocGen",
      type: "Document",
      skill_id: "s1",
      skill_version: "1",
      status: "draft",
      version: 0.1,
      access: "Project team",
      owner: "sarah.chen@example.com",
      updated_label: "Created",
      read_only: false,
      bootstrapped: false,
      audit: [{ at: "Created", at_iso: first.toISOString(), who: "Sarah Chen", action: "Created" }],
      source_ids: [],
      doc_gs_uri: "",
    };
    await store.record(document, first);
    const current = await store.currentOf("doc-1");
    expect(current?.writtenAt).toEqual(first);
    await store.record({ ...document, audit: [...document.audit, { at: "Downloaded", at_iso: "2026-10-02T12:01:00.000Z", who: "Sarah Chen", action: "Downloaded v0.1" }] }, new Date("2026-10-02T12:01:00.000Z"), current!.writtenAt);
    await expect(
      store.record({ ...document, audit: [...document.audit, { at: "Downloaded", at_iso: "2026-10-02T12:02:00.000Z", who: "Sarah Chen", action: "Downloaded v0.1" }] }, new Date("2026-10-02T12:02:00.000Z"), first),
    ).rejects.toMatchObject({ status: 409, code: "write_conflict" });
    expect((await store.currentOf("doc-1"))!.document.audit.map((entry) => entry.action)).toEqual(["Created", "Downloaded v0.1"]);
  });
  // The current row is the one with the latest written_at, and the SQL has no tie-breaker: a write in the same
  // millisecond as the row it replaces (or earlier, after clock skew) could tie with it or lose to it.
  describe("a write over the row it read", () => {
    const at = new Date("2026-10-02T12:00:00.000Z");
    const document = {
      id: "doc-1",
      title: "Week 40",
      kicker: "DocGen",
      type: "Document",
      skill_id: "s1",
      skill_version: "1",
      status: "draft",
      version: 0.1,
      access: "Project team",
      owner: "sarah.chen@example.com",
      updated_label: "Created",
      read_only: false,
      bootstrapped: false,
      audit: [{ at: "Created", at_iso: at.toISOString(), who: "Sarah Chen", action: "Created" }],
      source_ids: [],
      doc_gs_uri: "",
    };
    const writtenAt = (db: MemoryDatabase) => (db.rows.get("document_versions") ?? []).map((row) => new Date(row.written_at as Date).getTime());

    for (const [label, clock] of [["at the same instant", at], ["earlier", new Date(at.getTime() - 5_000)]] as const) {
      it(`lands a delete strictly after the live row when the clock reads ${label}`, async () => {
        const db = new MemoryDatabase();
        const store = new DocumentsStore(db);
        await store.record(document, at);
        await store.remove("doc-1", "Sarah Chen", clock);
        const [live, tombstone] = writtenAt(db);
        expect(tombstone).toBeGreaterThan(live);
        expect(await store.list()).toEqual([]);
        expect(await store.currentOf("doc-1")).toBeUndefined();
        // The audit line carries the time the tombstone was written.
        const last = JSON.parse(String(db.rows.get("document_versions")!.at(-1)!.audit)).at(-1);
        expect(new Date(last.at_iso).getTime()).toBe(tombstone);
      });
    }

    it("refuses the second of two writers that read the same row in the same millisecond", async () => {
      const db = new MemoryDatabase();
      const store = new DocumentsStore(db);
      await store.record(document, at);
      await store.record({ ...document, updated_label: "First" }, at, at);
      await expect(store.record({ ...document, updated_label: "Second" }, at, at)).rejects.toMatchObject({ status: 409, code: "write_conflict" });
      expect((await store.currentOf("doc-1"))!.document.updated_label).toBe("First");
    });
  });
});
