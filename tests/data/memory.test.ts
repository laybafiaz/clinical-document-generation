import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";

const TYPES = { email: "STRING", name: "STRING", written_at: "TIMESTAMP", written_by: "STRING" } as const;

describe("MemoryDatabase", () => {
  it("keeps every appended row and answers with the newest per key", async () => {
    const db = new MemoryDatabase();
    await db.insert("users_versions", { email: "a@x", name: "A1", written_at: new Date("2026-01-01T00:00:00Z") }, TYPES);
    await db.insert("users_versions", { email: "b@x", name: "B1", written_at: new Date("2026-01-02T00:00:00Z") }, TYPES);
    await db.insert("users_versions", { email: "a@x", name: "A2", written_at: new Date("2026-01-03T00:00:00Z") }, TYPES);
    const rows = await db.current("users_versions", { key: "email", columns: ["email", "name"] });
    expect(rows).toEqual([{ email: "a@x", name: "A2" }, { email: "b@x", name: "B1" }]);
    expect(db.rows.get("users_versions")).toHaveLength(3);
    expect(db.rows.get("users_versions")?.[0]).toEqual({ email: "a@x", name: "A1", written_at: new Date("2026-01-01T00:00:00Z"), written_by: null });
  });
  it("orders by another column when asked and returns nothing for an empty table", async () => {
    const db = new MemoryDatabase();
    const T = { skill_id: "STRING", version: "INT64", created_at: "TIMESTAMP" } as const;
    await db.insert("skill_versions", { skill_id: "s", version: 2, created_at: new Date("2026-01-05T00:00:00Z") }, T);
    await db.insert("skill_versions", { skill_id: "s", version: 1, created_at: new Date("2026-01-06T00:00:00Z") }, T);
    const rows = await db.current("skill_versions", { key: "skill_id", columns: ["skill_id", "version"], orderBy: "created_at" });
    expect(rows).toEqual([{ skill_id: "s", version: 1 }]);
    expect(await db.current("nothing", { key: "id", columns: ["id"] })).toEqual([]);
  });
});

describe("MemoryDatabase: scope, sort, history, batches", () => {
  const types = { id: "STRING", recipient_email: "STRING", title: "STRING", read_at: "TIMESTAMP", created_at: "TIMESTAMP", written_at: "TIMESTAMP" } as const;
  async function seeded() {
    const db = new MemoryDatabase();
    await db.insertMany(
      "notifications_versions",
      [
        { id: "n1", recipient_email: "a@example.com", title: "One", read_at: null, created_at: new Date("2026-01-01T00:00:00Z"), written_at: new Date("2026-01-01T00:00:00Z") },
        { id: "n2", recipient_email: "b@example.com", title: "Two", read_at: null, created_at: new Date("2026-01-02T00:00:00Z"), written_at: new Date("2026-01-02T00:00:00Z") },
        { id: "n1", recipient_email: "a@example.com", title: "One", read_at: new Date("2026-01-03T00:00:00Z"), created_at: new Date("2026-01-01T00:00:00Z"), written_at: new Date("2026-01-03T00:00:00Z") },
        { id: "n3", recipient_email: "a@example.com", title: "Three", read_at: null, created_at: new Date("2026-01-04T00:00:00Z"), written_at: new Date("2026-01-04T00:00:00Z") },
      ],
      types,
    );
    return db;
  }
  it("applies the scope before the window and the sort after it", async () => {
    const db = await seeded();
    const rows = await db.current("notifications_versions", {
      key: "id",
      columns: ["id", "read_at"],
      scope: { recipient_email: { value: "a@example.com", type: "STRING" } },
      sort: [{ column: "created_at", direction: "DESC" }],
    });
    expect(rows.map((r) => r.id)).toEqual(["n3", "n1"]);
    expect(rows[1].read_at).toEqual(new Date("2026-01-03T00:00:00Z")); // the newest version of n1
  });
  it("returns every version in scope for a history read, newest first when asked", async () => {
    const db = await seeded();
    const rows = await db.history("notifications_versions", { columns: ["id", "written_at"], scope: { id: { value: "n1", type: "STRING" } }, sort: [{ column: "written_at", direction: "DESC" }] });
    expect(rows.map((r) => (r.written_at as Date).toISOString())).toEqual(["2026-01-03T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
  });
  it("partitions by a composite key", async () => {
    const db = new MemoryDatabase();
    const t = { document_id: "STRING", unit_id: "STRING", status: "STRING", written_at: "TIMESTAMP" } as const;
    await db.insert("document_unit_versions", { document_id: "d1", unit_id: "d1:s1", status: "PENDING", written_at: new Date(1) }, t);
    await db.insert("document_unit_versions", { document_id: "d1", unit_id: "d1:s1", status: "APPROVED", written_at: new Date(2) }, t);
    await db.insert("document_unit_versions", { document_id: "d2", unit_id: "d2:s1", status: "PENDING", written_at: new Date(3) }, t);
    const rows = await db.current("document_unit_versions", { key: ["document_id", "unit_id"], columns: ["unit_id", "status"], scope: { document_id: { value: "d1", type: "STRING" } } });
    expect(rows).toEqual([{ unit_id: "d1:s1", status: "APPROVED" }]);
  });
  it("keeps struct arrays and JSON values as given", async () => {
    const db = new MemoryDatabase();
    const t = { skill_id: "STRING", skill_files: { structArray: { file_id: "STRING", size: "INT64" } }, raw: "STRING", created_at: "TIMESTAMP" } as const;
    await db.insert("skill_versions", { skill_id: "s1", skill_files: [{ file_id: "f1", size: 12 }], raw: '{"name":"A"}', created_at: new Date(1) }, t);
    const [row] = await db.current("skill_versions", { key: "skill_id", columns: ["skill_files", "raw"], orderBy: "created_at" });
    expect(row.skill_files).toEqual([{ file_id: "f1", size: 12 }]);
    expect(row.raw).toBe('{"name":"A"}');
  });
});
