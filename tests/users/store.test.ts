import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/server/data/bigquery";
import { MemoryDatabase } from "@/server/data/memory";
import { UsersStore, type User } from "@/server/users/store";

const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
afterEach(() => vi.restoreAllMocks());

describe("UsersStore", () => {
  it("appends a version row and reads the current user back, normalising the e-mail", async () => {
    const db = new MemoryDatabase();
    const store = new UsersStore(db, 0);
    await store.append({ ...maya, email: " Maya.Patel@example.com " }, "");
    expect(db.rows.get("users_versions")?.[0]).toMatchObject({ email: "maya.patel@example.com", written_by: "maya.patel@example.com", status: "active", sub: "" });
    expect(db.rows.get("users_versions")?.[0].written_at).toBeInstanceOf(Date);
    expect(await store.get("MAYA.PATEL@example.com")).toEqual(maya);
    expect(await store.get("nobody@example.com")).toBeUndefined();
  });
  it("treats a mixed-case row written by another writer as the same account and keeps the newest", async () => {
    const db = new MemoryDatabase();
    await db.insert(
      "users_versions",
      { email: "Maya.Patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: null, written_at: new Date("2026-01-01T00:00:00Z"), written_by: "seed" },
      { email: "STRING", name: "STRING", persona: "STRING", role: "STRING", initials: "STRING", status: "STRING", sub: "STRING", written_at: "TIMESTAMP", written_by: "STRING" },
    );
    const store = new UsersStore(db, 0);
    await store.append({ ...maya, persona: "business-admin", role: "Business Administrator" }, "alex.rivera@example.com");
    const users = await store.list();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ email: "maya.patel@example.com", persona: "business-admin" });
  });
  it("normalises a legacy persona alias stored on the row to its canonical id", async () => {
    const db = new MemoryDatabase();
    await db.insert(
      "users_versions",
      { email: "maya.patel@example.com", name: "Maya Patel", persona: "skill-creator", role: "Skills Creator", initials: "MP", status: "active", sub: null, written_at: new Date("2026-01-01T00:00:00Z"), written_by: "seed" },
      { email: "STRING", name: "STRING", persona: "STRING", role: "STRING", initials: "STRING", status: "STRING", sub: "STRING", written_at: "TIMESTAMP", written_by: "STRING" },
    );
    const store = new UsersStore(db, 0);
    expect((await store.get("maya.patel@example.com"))?.persona).toBe("skills-creator");
  });
  it("caches list reads for the configured time and drops the cache on its own writes", async () => {
    const db = new MemoryDatabase();
    let clock = 0;
    const store = new UsersStore(db, 15_000, () => new Date(clock));
    await store.append(maya, "");
    expect(await store.list()).toHaveLength(1);
    await db.insert("users_versions", { email: "other@example.com", name: "O", persona: "administrator", role: "System Administrator", initials: "O", status: "active", sub: null, written_at: new Date(1), written_by: "x" },
      { email: "STRING", name: "STRING", persona: "STRING", role: "STRING", initials: "STRING", status: "STRING", sub: "STRING", written_at: "TIMESTAMP", written_by: "STRING" });
    expect(await store.list()).toHaveLength(1); // still cached
    clock = 16_000;
    expect(await store.list()).toHaveLength(1); // stale roster served while the refresh runs
    await tick();
    expect(await store.list()).toHaveLength(2); // refreshed
    await store.append({ ...maya, name: "Maya P." }, "");
    expect((await store.get(maya.email))?.name).toBe("Maya P."); // write invalidated the cache
  });
  it("keeps the last good roster when a refresh fails, logs once and retries after the interval", async () => {
    const inner = new MemoryDatabase();
    let clock = 0;
    let failing = false;
    let reads = 0;
    const db: Database = {
      insert: (table, row, types) => inner.insert(table, row, types),
      insertMany: (table, rows, types) => inner.insertMany(table, rows, types),
      insertUnlessExists: (table, row, types, absent) => inner.insertUnlessExists(table, row, types, absent),
      insertIfCurrent: (table, row, types, key, orderBy, expected) => inner.insertIfCurrent(table, row, types, key, orderBy, expected),
      current: async (table, query) => {
        reads += 1;
        if (failing) throw new Error("BigQuery unavailable");
        return inner.current(table, query);
      },
      history: (table, query) => inner.history(table, query),
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = new UsersStore(db, 15_000, () => new Date(clock));
    await store.append(maya, "");
    expect(await store.list()).toHaveLength(1);
    expect(reads).toBe(1);
    clock = 16_000;
    failing = true;
    expect(await store.list()).toHaveLength(1); // served from the cache
    await tick();
    expect(reads).toBe(2);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(await store.list()).toHaveLength(1); // still served, no second attempt within the interval
    expect(reads).toBe(2);
    clock = 32_000;
    failing = false;
    await inner.insert("users_versions", { email: "other@example.com", name: "O", persona: "administrator", role: "System Administrator", initials: "O", status: "active", sub: null, written_at: new Date(1), written_by: "x" },
      { email: "STRING", name: "STRING", persona: "STRING", role: "STRING", initials: "STRING", status: "STRING", sub: "STRING", written_at: "TIMESTAMP", written_by: "STRING" });
    expect(await store.list()).toHaveLength(1); // stale served once more while the retry runs
    await tick();
    expect(await store.list()).toHaveLength(2); // recovered
  });
  it("fails the first read when the data store is unavailable and has nothing cached", async () => {
    const db: Database = {
      insert: async () => undefined,
      insertMany: async () => undefined,
      insertUnlessExists: async () => true,
      insertIfCurrent: async () => true,
      current: async () => {
        throw new Error("BigQuery unavailable");
      },
      history: async () => {
        throw new Error("BigQuery unavailable");
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = new UsersStore(db, 15_000);
    await expect(store.list()).rejects.toThrow("BigQuery unavailable");
    await expect(store.get("maya.patel@example.com")).rejects.toThrow("BigQuery unavailable");
  });
});
