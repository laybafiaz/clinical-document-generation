import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { SessionsStore, type SkillSession } from "@/server/skill-sessions/store";

const at = (ms: number) => new Date(ms);
const session = (over: Partial<SkillSession>): SkillSession => ({ id: "sks-1", ownerEmail: "maya.patel@example.com", skillId: "s1", status: "active", summary: "", createdAt: at(1), lastActiveAt: at(1), ...over });

describe("SessionsStore", () => {
  it("appends versions and serves the newest per id, newest activity first, without deleted ones", async () => {
    const db = new MemoryDatabase();
    let clock = 10;
    const store = new SessionsStore(db, () => at(clock++));
    await store.append(session({ id: "sks-1", lastActiveAt: at(100) }));
    await store.append(session({ id: "sks-2", skillId: "s2", lastActiveAt: at(300) }));
    await store.append(session({ id: "sks-1", status: "paused", lastActiveAt: at(200) }));
    await store.append(session({ id: "sks-3", skillId: "s3", status: "deleted", lastActiveAt: at(400) }));
    await store.append(session({ id: "sks-4", ownerEmail: "Other@example.com", skillId: "s4", lastActiveAt: at(500) }));
    const rows = await store.listFor("MAYA.PATEL@example.com");
    expect(rows.map((r) => [r.id, r.status])).toEqual([["sks-2", "active"], ["sks-1", "paused"]]);
    expect(db.rows.get("skill_sessions_versions")!.map((r) => r.written_at)).toEqual([at(10), at(11), at(12), at(13), at(14)]);
    expect(db.rows.get("skill_sessions_versions")![4].owner_email).toBe("other@example.com");
    expect(await store.get("sks-1")).toMatchObject({ status: "paused", lastActiveAt: at(200) });
    expect(await store.get("sks-3")).toBeUndefined();
    expect(await store.get("nope")).toBeUndefined();
  });
});
