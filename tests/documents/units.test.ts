import { describe, expect, it } from "vitest";
import type { Unit } from "@/lib/types";
import { MemoryDatabase } from "@/server/data/memory";
import { UnitsStore } from "@/server/documents/units";

function unit(over: Partial<Unit> = {}): Unit {
  return {
    id: "doc-1:background",
    docId: "doc-1",
    sectionId: "background",
    heading: "Background",
    contentMd: "",
    citations: [],
    confidence: 0,
    status: "PENDING",
    modelId: "mock",
    skillRev: "1.0",
    version: 0,
    updatedAt: "2026-10-07T10:00:00.000Z",
    ...over,
  };
}

describe("UnitsStore", () => {
  it("keeps every version and reads back the latest of each unit", async () => {
    let now = new Date("2026-10-07T10:00:00Z");
    const db = new MemoryDatabase();
    const units = new UnitsStore(db, () => now);
    await units.record([unit(), unit({ id: "doc-1:methods", sectionId: "methods", heading: "Methods" })]);
    now = new Date("2026-10-07T10:05:00Z");
    await units.record([
      unit({ contentMd: "The study enrolled 40 patients.", status: "FILLED_CITED", version: 1, note: "kept" }),
    ]);

    expect(db.rows.get("document_unit_versions")).toHaveLength(3);
    const current = await units.current("doc-1");
    expect(current.map((u) => [u.sectionId, u.status, u.contentMd])).toEqual(
      expect.arrayContaining([
        ["background", "FILLED_CITED", "The study enrolled 40 patients."],
        ["methods", "PENDING", ""],
      ]),
    );
    expect(current.find((u) => u.sectionId === "background")).toMatchObject({ version: 1, note: "kept" });
  });

  it("reads one document's units, or every document's", async () => {
    const units = new UnitsStore(new MemoryDatabase(), () => new Date("2026-10-07T10:00:00Z"));
    await units.record([unit(), unit({ id: "doc-2:background", docId: "doc-2" })]);
    expect((await units.current("doc-2")).map((u) => u.id)).toEqual(["doc-2:background"]);
    expect((await units.current()).map((u) => u.id).sort()).toEqual(["doc-1:background", "doc-2:background"]);
  });

  it("skips a row whose body names another document or unit", async () => {
    const db = new MemoryDatabase();
    const units = new UnitsStore(db, () => new Date("2026-10-07T10:00:00Z"));
    const types = {
      document_id: "STRING",
      unit_id: "STRING",
      section_id: "STRING",
      status: "STRING",
      body: "JSON",
      written_at: "TIMESTAMP",
    } as const;
    await db.insert(
      "document_unit_versions",
      {
        document_id: "doc-1",
        unit_id: "doc-1:background",
        section_id: "background",
        status: "PENDING",
        body: JSON.stringify(unit({ id: "doc-9:background", docId: "doc-9" })),
        written_at: new Date(),
      },
      types,
    );
    await db.insert(
      "document_unit_versions",
      {
        document_id: "doc-1",
        unit_id: "doc-1:methods",
        section_id: "methods",
        status: "DONE",
        body: "{not json",
        written_at: new Date(),
      },
      types,
    );
    expect(await units.current("doc-1")).toEqual([]);
  });

  it("prefers the higher version over the later write, then the later write within a version", async () => {
    let now = new Date("2026-10-07T10:05:00Z");
    const units = new UnitsStore(new MemoryDatabase(), () => now);
    await units.record([unit({ status: "APPROVED", version: 2 })]);
    now = new Date("2026-10-07T10:06:00Z");
    // A run that started before the Accept, saved after it.
    await units.record([unit({ status: "FILLED_CITED", version: 1 })]);
    expect((await units.current("doc-1"))[0]).toMatchObject({ status: "APPROVED", version: 2 });

    now = new Date("2026-10-07T10:07:00Z");
    await units.record([unit({ status: "APPROVED", version: 2, note: "noted" })]);
    expect((await units.current("doc-1"))[0]).toMatchObject({ version: 2, note: "noted" });
  });

  it("reads the units of the documents named, and only those", async () => {
    const units = new UnitsStore(new MemoryDatabase(), () => new Date("2026-10-07T10:00:00Z"));
    await units.record([unit(), unit({ id: "doc-2:background", docId: "doc-2" }), unit({ id: "doc-3:background", docId: "doc-3" })]);
    expect((await units.current(["doc-1", "doc-3"])).map((u) => u.id).sort()).toEqual(["doc-1:background", "doc-3:background"]);
    expect(await units.current([])).toEqual([]);
  });

  it("writes nothing for an empty list", async () => {
    const db = new MemoryDatabase();
    await new UnitsStore(db, () => new Date()).record([]);
    expect(db.rows.get("document_unit_versions")).toBeUndefined();
  });
});
