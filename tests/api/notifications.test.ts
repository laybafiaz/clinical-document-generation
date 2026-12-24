import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { newNotificationId } from "@/server/notifications/store";
import { SkillRecord } from "@/shared/api/skills";
import { GET as list } from "../../src/app/api/notifications/route";
import { POST as readAll } from "../../src/app/api/notifications/read-all/route";
import { POST as readOne } from "../../src/app/api/notifications/[notificationId]/read/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db, { now: () => new Date(5_000) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

describe("notifications routes", () => {
  it("lists the caller's notices newest first with tone, href, done and stage, and counts unread ones that still need action", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "s1", name: "S1", owner: roster.maya.email, status: "published" }), [], { writeKind: "manual_save", createdBy: "" });
    const base = { recipientEmail: roster.maya.email, skillId: "s1", skillName: "S1", body: "b", readAt: null };
    await deps.notifications.append({ ...base, id: "a", title: "New feedback", createdAt: new Date(100) });
    await deps.notifications.append({ ...base, id: "b", title: "Skill approved", createdAt: new Date(300) });
    await deps.notifications.append({ ...base, id: "c", title: "Skill approved", createdAt: new Date(200), recipientEmail: roster.sarah.email });
    const response = await list(request("/api/notifications", "GET", roster.cookie(roster.maya)));
    const body = await response.json();
    expect(body.items.map((i: { id: string; done: boolean; tone: string; href: string; stage: string }) => [i.id, i.done, i.tone, i.href, i.stage])).toEqual([["b", false, "success", "/skills/s1", ""], ["a", true, "warning", "/skills/s1", "Approved"]]);
    expect(body.unread_count).toBe(1);
    expect(body.items[0].created_at).toBe(new Date(300).toISOString());
  });

  it("drops a notice whose skill no longer exists, but keeps a user:-scoped notice regardless", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "s1", name: "S1", owner: roster.maya.email, status: "published" }), [], { writeKind: "manual_save", createdBy: "" });
    const base = { recipientEmail: roster.maya.email, body: "b", readAt: null, createdAt: new Date(100) };
    await deps.notifications.append({ ...base, id: "kept", skillId: "s1", skillName: "S1", title: "Passed" });
    await deps.notifications.append({ ...base, id: "orphan", skillId: "deleted-skill", skillName: "Gone", title: "Passed" });
    await deps.notifications.append({ ...base, id: "user-scoped", skillId: "user:someone@example.com", skillName: "Someone", title: "Role assigned" });
    const response = await list(request("/api/notifications", "GET", roster.cookie(roster.maya)));
    const body = await response.json();
    expect(body.items.map((i: { id: string }) => i.id).sort()).toEqual(["kept", "user-scoped"]);
  });

  it("keeps a notice that names no skill at all (empty skill id)", async () => {
    const base = { recipientEmail: roster.maya.email, body: "b", readAt: null, createdAt: new Date(100) };
    await deps.notifications.append({ ...base, id: "no-skill", skillId: "", skillName: "", title: "Welcome" });
    await deps.notifications.append({ ...base, id: "orphan", skillId: "deleted-skill", skillName: "Gone", title: "Passed" });
    const response = await list(request("/api/notifications", "GET", roster.cookie(roster.maya)));
    const body = await response.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(["no-skill"]);
    expect(body.unread_count).toBe(1);
  });
  it("marks one notice read (only for its recipient) and marks all read with a single batch write", async () => {
    const base = { skillId: "user:x@example.com", skillName: "X", body: "b", readAt: null, createdAt: new Date(100) };
    await deps.notifications.append({ ...base, id: newNotificationId(), recipientEmail: roster.maya.email, title: "Role changed" });
    await deps.notifications.append({ ...base, id: "keep", recipientEmail: roster.maya.email, title: "Role assigned" });
    await deps.notifications.append({ ...base, id: "theirs", recipientEmail: roster.sarah.email, title: "Role assigned" });
    const wrong = await readOne(request("/api/notifications/theirs/read", "POST", roster.cookie(roster.maya)), withParams({ notificationId: "theirs" }));
    expect([wrong.status, (await wrong.json()).error.code]).toEqual([404, "notification_not_found"]);
    const one = await readOne(request("/api/notifications/keep/read", "POST", roster.cookie(roster.maya)), withParams({ notificationId: "keep" }));
    expect(await one.json()).toMatchObject({ id: "keep", read: true });
    const before = db.rows.get("notifications_versions")!.length;
    const all = await readAll(request("/api/notifications/read-all", "POST", roster.cookie(roster.maya)));
    const body = await all.json();
    expect(body.unread_count).toBe(0);
    expect(body.items.every((i: { read: boolean }) => i.read)).toBe(true);
    expect(db.rows.get("notifications_versions")!.length - before).toBe(1); // only the one still-unread notice was written
    expect(db.rows.get("notifications_versions")!.at(-1)).toMatchObject({ read_at: new Date(5_000) });
  });
});
