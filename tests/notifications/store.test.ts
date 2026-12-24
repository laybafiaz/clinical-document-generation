import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { NotificationsStore, type Notification } from "@/server/notifications/store";

const n = (over: Partial<Notification>): Notification => ({ id: "ntf-1", recipientEmail: "maya.patel@example.com", skillId: "s1", skillName: "S1", title: "New feedback", body: "b", createdAt: new Date(100), readAt: null, ...over });

describe("NotificationsStore reads", () => {
  it("lists the newest version of each notice for a recipient, newest created first", async () => {
    const db = new MemoryDatabase();
    let clock = 1;
    const store = new NotificationsStore(db, () => new Date(clock++));
    await store.append(n({ id: "ntf-1", createdAt: new Date(100) }));
    await store.append(n({ id: "ntf-2", createdAt: new Date(300), recipientEmail: "Maya.Patel@example.com" }));
    await store.append(n({ id: "ntf-1", createdAt: new Date(100), readAt: new Date(400) }));
    await store.appendMany([n({ id: "ntf-3", createdAt: new Date(200) }), n({ id: "ntf-9", recipientEmail: "other@example.com", createdAt: new Date(900) })]);
    const rows = await store.listFor("MAYA.PATEL@example.com");
    expect(rows.map((r) => [r.id, r.readAt?.getTime() ?? null])).toEqual([["ntf-2", null], ["ntf-3", null], ["ntf-1", 400]]);
    expect(db.rows.get("notifications_versions")!.map((r) => r.recipient_email)).toEqual(["maya.patel@example.com", "maya.patel@example.com", "maya.patel@example.com", "maya.patel@example.com", "other@example.com"]);
    expect(db.rows.get("notifications_versions")!.map((r) => (r.written_at as Date).getTime())).toEqual([1, 2, 3, 4, 4]);
  });
  it("finds the newest unread notice of a kind, ignoring read ones", async () => {
    const db = new MemoryDatabase();
    const store = new NotificationsStore(db, () => new Date(1));
    await store.append(n({ id: "a", createdAt: new Date(100), readAt: new Date(150) }));
    await store.append(n({ id: "b", createdAt: new Date(200) }));
    await store.append(n({ id: "c", createdAt: new Date(300), title: "Other" }));
    expect((await store.unreadFor("maya.patel@example.com", "s1", "New feedback"))?.id).toBe("b");
    expect(await store.unreadFor("maya.patel@example.com", "s2", "New feedback")).toBeUndefined();
  });
});
