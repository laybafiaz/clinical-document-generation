import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { MemoryDatabase } from "@/server/data/memory";
import { rawJson, SkillsStore } from "@/server/skills/store";
import { SkillRecord } from "@/shared/api/skills";

const base = SkillRecord.parse({ id: "dose-table-review", name: "Dose Table Review", owner: "maya.patel@example.com", description: "Dose tables." });
const messages = [{ role: "user", text: "hello", created_at: "Today 10:00" }];

function setup(ttlMs = 15_000) {
  const db = new MemoryDatabase();
  const objects = new MemoryObjectStore("b");
  let clock = 1_000_000;
  const now = () => new Date(clock);
  const store = new SkillsStore(db, objects, now, ttlMs);
  return { db, objects, store, tick: (ms: number) => (clock += ms) };
}

describe("SkillsStore", () => {
  it("appends a version row with the workspace URIs and reads the record back", async () => {
    const { db, objects, store } = setup();
    await store.append(base, messages, { writeKind: "manual_save", createdBy: "maya.patel@example.com" });
    const [row] = db.rows.get("skill_versions")!;
    expect(row).toMatchObject({
      skill_id: "dose-table-review", version: 1, title: "Dose Table Review", status: "draft", write_kind: "manual_save", created_by: "maya.patel@example.com",
      workspace_gs_uri: "gs://b/skills/dose-table-review/", skill_md_gs_uri: "gs://b/skills/dose-table-review/skill.md", chat_json_gs_uri: "gs://b/skills/dose-table-review/chat.json",
    });
    expect(row.created_at).toEqual(new Date(1_000_000));
    expect("skill_files" in row).toBe(false); // no files: the column is left out, as before
    expect(JSON.parse(row.raw as string)).not.toHaveProperty("messages");
    expect(await objects.readText("skills/dose-table-review/chat.json")).toContain('"text": "hello"');
    expect(await store.get("dose-table-review")).toEqual(base);
    expect(await store.messages("dose-table-review")).toEqual(messages);
    expect(await store.get("nobody")).toBeUndefined();
  });
  it("numbers versions from the current row and writes files as a struct array", async () => {
    const { db, store } = setup();
    await store.append(base, [], { writeKind: "manual_save", createdBy: "" });
    const withFile = { ...base, files: [{ id: "f1", name: "uspi.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 12, uploaded_by: "maya.patel@example.com" }] };
    await store.append(withFile, [], { writeKind: "file_upload", createdBy: "maya.patel@example.com" });
    const rows = db.rows.get("skill_versions")!;
    expect(rows.map((r) => r.version)).toEqual([1, 2]);
    expect(rows[0].created_by).toBe("maya.patel@example.com"); // empty createdBy falls back to the owner
    expect(rows[1].skill_files).toEqual([{ file_id: "f1", name: "uspi.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 12, uploaded_by: "maya.patel@example.com", gcs_uri: "gs://b/skills/dose-table-review/documents/uspi.pdf" }]);
    expect((await store.get("dose-table-review"))?.files).toHaveLength(1);
  });
  it("lists current records once per key, hides tombstones, caches the list and drops the cache on its own writes", async () => {
    const { db, store, tick } = setup();
    await store.append(base, [], { writeKind: "manual_save", createdBy: "" });
    await store.append({ ...base, id: "other", name: "Other" }, [], { writeKind: "manual_save", createdBy: "" });
    tick(1);
    await store.tombstone({ ...base, id: "other", name: "Other" }, { writeKind: "rename", createdBy: "" });
    expect(db.rows.get("skill_versions")!.at(-1)).toMatchObject({ skill_id: "other", version: 2, status: "deleted", write_kind: "rename", skill_md_gs_uri: null });
    expect((await store.list()).map((s) => s.id)).toEqual(["dose-table-review"]);
    expect(await store.get("other")).toBeUndefined();
    // another writer appends a newer version: the cached list does not see it until the TTL passes
    tick(1);
    await db.insert("skill_versions", { skill_id: "dose-table-review", version: 9, title: "Renamed", status: "draft", raw: rawJson({ ...base, name: "Renamed" }), write_kind: "manual_save", created_at: new Date(1_000_002), created_by: "x" },
      { skill_id: "STRING", version: "INT64", title: "STRING", status: "STRING", raw: "STRING", write_kind: "STRING", created_at: "TIMESTAMP", created_by: "STRING" });
    expect((await store.list())[0].name).toBe("Dose Table Review");
    expect((await store.get("dose-table-review"))?.name).toBe("Renamed"); // single reads are always fresh
    tick(15_001);
    expect((await store.list())[0].name).toBe("Renamed");
    await store.append({ ...base, name: "Renamed again" }, [], { writeKind: "manual_save", createdBy: "" });
    expect((await store.list())[0].name).toBe("Renamed again");
    expect(db.rows.get("skill_versions")!.at(-1)!.version).toBe(10); // continues from the row another writer added
  });
  it("returns the history newest first with the raw payload, and skips a row whose raw is unreadable", async () => {
    const { db, store } = setup();
    await store.append(base, [], { writeKind: "manual_save", createdBy: "" });
    await store.append({ ...base, description: "v2" }, [], { writeKind: "instruction_edit", createdBy: "" });
    const history = await store.history("dose-table-review");
    expect(history.map((h) => [h.version, h.write_kind])).toEqual([[2, "instruction_edit"], [1, "manual_save"]]);
    expect(JSON.parse(history[0].raw).description).toBe("v2");
    await db.insert("skill_versions", { skill_id: "broken", version: 1, title: "B", status: "draft", raw: "not json", write_kind: "manual_save", created_at: new Date(1), created_by: "" },
      { skill_id: "STRING", version: "INT64", title: "STRING", status: "STRING", raw: "STRING", write_kind: "STRING", created_at: "TIMESTAMP", created_by: "STRING" });
    store.invalidate();
    expect((await store.list()).map((s) => s.id)).toEqual(["dose-table-review"]);
  });
  it("stops history at a tombstone, hiding the previous occupant's chain from a reused id", async () => {
    const { store } = setup();
    await store.append(base, [], { writeKind: "manual_save", createdBy: "" }); // v1
    await store.append({ ...base, description: "v2" }, [], { writeKind: "instruction_edit", createdBy: "" }); // v2
    await store.tombstone(base, { writeKind: "rename", createdBy: "" }); // v3: tombstone
    await store.append({ ...base, name: "New owner", owner: "other.user@example.com" }, [], { writeKind: "manual_save", createdBy: "other.user@example.com" }); // v4: reused id
    const history = await store.history(base.id);
    expect(history.map((h) => h.version)).toEqual([4]); // versions 1 and 2, before the tombstone, are gone
    expect(JSON.parse(history[0].raw).name).toBe("New owner");
  });
  it("refuses an append whose expected row is no longer current, and an insert of a version that already exists", async () => {
    const { db, store } = setup();
    await store.append(base, [], { writeKind: "manual_save", createdBy: "" });
    await store.append({ ...base, description: "v2" }, [], { writeKind: "instruction_edit", createdBy: "", expectedRowVersion: 1 });
    await expect(store.append({ ...base, description: "stale" }, [], { writeKind: "instruction_edit", createdBy: "", expectedRowVersion: 1 })).rejects.toMatchObject({
      status: 409,
      code: "write_conflict",
    });
    const wrote = await db.insertUnlessExists(
      "skill_versions",
      { skill_id: "dose-table-review", version: 2, title: "x", status: "draft", raw: "{}", write_kind: "manual_save", created_at: new Date(3), created_by: "" },
      { skill_id: "STRING", version: "INT64", title: "STRING", status: "STRING", raw: "STRING", write_kind: "STRING", created_at: "TIMESTAMP", created_by: "STRING" },
      { skill_id: { value: "dose-table-review", type: "STRING" }, version: { value: 2, type: "INT64" } },
    );
    expect(wrote).toBe(false);
    expect(await store.getCurrent("dose-table-review")).toMatchObject({ rowVersion: 2, record: { description: "v2" } });
  });

  it("writes nothing to the workspace for a refused append: the chat and skill.md stay the winning writer's", async () => {
    const { db, objects, store } = setup();
    await store.append(base, messages, { writeKind: "manual_save", createdBy: "" });
    const chat = await objects.readText("skills/dose-table-review/chat.json");
    const skillMd = await objects.readText("skills/dose-table-review/skill.md");
    const stale = [...messages, { role: "assistant", kind: "run", text: "Document 1 is ready.", created_at: "" }];
    // A stale expected row: refused by the version check.
    await expect(store.append({ ...base, description: "stale" }, stale, { writeKind: "iteration", createdBy: "", expectedRowVersion: 0 })).rejects.toMatchObject({ code: "write_conflict" });
    // A version another writer took between the check and the insert: refused by the insert.
    const insert = db.insertUnlessExists.bind(db);
    db.insertUnlessExists = async () => false;
    await expect(store.append({ ...base, description: "raced" }, stale, { writeKind: "chat", createdBy: "", expectedRowVersion: 1 })).rejects.toMatchObject({ code: "write_conflict" });
    db.insertUnlessExists = insert;
    expect(await objects.readText("skills/dose-table-review/chat.json")).toBe(chat);
    expect(await objects.readText("skills/dose-table-review/skill.md")).toBe(skillMd);
    expect(await store.messages("dose-table-review")).toEqual(messages);
  });
});
