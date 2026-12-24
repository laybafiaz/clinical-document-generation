import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps } from "@/server/deps";
import { NotificationsStore } from "@/server/notifications/store";
import { notifyCommentReply, notifyFeedback, notifyRoleRequested, notifyRoleSet, notifySkillCreator, notifySkillForPublication, notifyTestersAssigned, notifyTestingComplete, outcomeCopy } from "@/server/notifications/notify";
import { UsersStore, type User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";
import { seedRoster } from "../support/skills";

const admin: User = { email: "alex.rivera@example.com", name: "Alex Rivera", persona: "administrator", role: "System Administrator", initials: "AR", status: "active", sub: "" };
const formerAdmin: User = { ...admin, email: "gone@example.com", status: "inactive" };
const newcomer: User = { email: "first.last@example.com", name: "First Last", persona: "", role: "No role yet", initials: "FL", status: "pending", sub: "" };

describe("role notifications", () => {
  it("tells every active administrator about a first sign-in", async () => {
    const db = new MemoryDatabase();
    const users = new UsersStore(db, 0);
    await users.append(admin, "");
    await users.append(formerAdmin, "");
    const notifications = new NotificationsStore(db, () => new Date("2026-10-01T00:00:00Z"));
    await notifyRoleRequested({ users, notifications }, newcomer);
    const rows = db.rows.get("notifications_versions") ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipient_email: "alex.rivera@example.com",
      skill_id: "user:first.last@example.com",
      skill_name: "First Last",
      title: "Role requested",
      body: "First Last (first.last@example.com) signed in for the first time and is waiting for a role.",
      read_at: null,
    });
    expect(String(rows[0].id)).toMatch(/^ntf-[0-9a-f]{16}$/);
    expect(rows[0].created_at).toEqual(new Date("2026-10-01T00:00:00Z"));
  });
  it("tells a user about an assigned or changed role", async () => {
    const db = new MemoryDatabase();
    const notifications = new NotificationsStore(db);
    const users = new UsersStore(db, 0);
    const user: User = { ...newcomer, persona: "skills-creator", role: "Skills Creator", status: "active" };
    await notifyRoleSet({ notifications, users }, user, "Alex Rivera", true);
    await notifyRoleSet({ notifications, users }, user, "Alex Rivera", false);
    const rows = db.rows.get("notifications_versions") ?? [];
    expect(rows.map((r) => [r.title, r.body])).toEqual([
      ["Role assigned", "Alex Rivera gave you the Skills Creator role. Welcome to DocGen."],
      ["Role changed", "Alex Rivera changed your role to Skills Creator."],
    ]);
    expect(rows[0]).toMatchObject({ recipient_email: "first.last@example.com", skill_id: "user:first.last@example.com" });
  });
});

describe("skill notices", () => {
  const skill = SkillRecord.parse({ id: "dose-table-review", name: "Dose Table Review", owner: "maya.patel@example.com", testers: [{ email: "sarah.chen@example.com", name: "Sarah Chen", status: "complete", verdict: "Passed" }, { email: "sam.nguyen@example.com", name: "Sam Nguyen", status: "assigned" }] });
  async function setup() {
    let clock = 1_000;
    const deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date(clock) });
    const db = deps.db as MemoryDatabase;
    const roster = await seedRoster(deps);
    return { deps, roster, tick: (ms: number) => (clock += ms), rows: () => db.rows.get("notifications_versions") ?? [] };
  }
  it("tells every active business administrator about a publication request and updates the unread notice instead of stacking", async () => {
    const { deps, rows, tick } = await setup();
    await notifySkillForPublication(deps, skill, "Maya Patel");
    expect(rows().map((r) => [r.recipient_email, r.title, r.body])).toEqual([["jordan.lee@example.com", "Ready for publication", "Maya Patel finished SME testing and submitted Dose Table Review for publication."]]);
    tick(10);
    await notifySkillForPublication(deps, { ...skill, name: "Dose Table Review v2" }, "Maya Patel");
    const all = rows();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ id: all[0].id, skill_name: "Dose Table Review v2", created_at: new Date(1_010), read_at: null });
  });
  it("words an SME outcome as the tag and who sent feedback, with the testing progress", async () => {
    expect(outcomeCopy("Sarah Chen", "Dose", "Passed: looks right")).toEqual(["Passed", "Sarah Chen sent feedback on Dose: “looks right”"]);
    expect(outcomeCopy("Sarah Chen", "Dose", "Needs revisions: units")).toEqual(["Needs revisions", "Sarah Chen sent feedback on Dose: “units”"]);
    expect(outcomeCopy("Sarah Chen", "Dose", "pass")).toEqual(["Passed", "Sarah Chen sent feedback on Dose."]);
    expect(outcomeCopy("Sarah Chen", "Dose", "Mixed feelings")).toEqual(["Feedback sent", "Sarah Chen sent feedback on Dose: “Mixed feelings”"]);
    const { deps, rows } = await setup();
    await notifyTestingComplete(deps, skill, "Sarah Chen", "Passed: looks right");
    expect(rows()[0]).toMatchObject({ recipient_email: "maya.patel@example.com", title: "Passed", body: "Sarah Chen sent feedback on Dose Table Review: “looks right”. 1 of 2 SMEs have finished." });
    await notifyTestingComplete(deps, { ...skill, status: "draft", testers: skill.testers.map((t) => ({ ...t, status: "complete" })) }, "Sam Nguyen", "");
    expect(rows()[1].body).toBe("Sam Nguyen completed testing Dose Table Review. It is back in Draft: revise it, then send it to the SMEs again.");
    await notifyTestingComplete(deps, skill, "Maya Patel", "Passed"); // the creator testing their own skill hears nothing
    expect(rows()).toHaveLength(2);
  });
  it("tells the creator about a rejection with 'Skill rejected', and never tells document creators", async () => {
    const { deps, rows } = await setup();
    await notifySkillCreator(deps, skill, "Jordan Lee", "reject");
    expect(rows().map((r) => [r.recipient_email, r.title, r.body])).toEqual([["maya.patel@example.com", "Skill rejected", "Jordan Lee rejected Dose Table Review."]]);
    // only the creator hears about it - document creators are never notified of a rejection
    expect(rows().some((r) => r.recipient_email === "sarah.chen@example.com" || r.recipient_email === "sam.nguyen@example.com")).toBe(false);
  });

  it("tells the creator about decisions, document creators about a publication, testers about assignments, and comment authors about replies", async () => {
    const { deps, rows } = await setup();
    await notifySkillCreator(deps, skill, "Jordan Lee", "publish");
    expect(rows().map((r) => [r.recipient_email, r.title])).toEqual([["maya.patel@example.com", "Skill approved"], ["sarah.chen@example.com", "New skill available"], ["sam.nguyen@example.com", "New skill available"]]); // every active document creator, in roster order
    await notifyTestersAssigned(deps, skill, [{ email: "sarah.chen@example.com", name: "Sarah Chen", status: "assigned", verdict: "" }, { email: "ghost@example.com", name: "", status: "assigned", verdict: "" }], "Maya Patel");
    expect(rows().at(-1)).toMatchObject({ recipient_email: "sarah.chen@example.com", title: "Testing requested", body: "Maya Patel asked you to test Dose Table Review. Generate a test document and share your feedback." });
    await notifyFeedback(deps, skill, { email: "sarah.chen@example.com", name: "Sarah Chen" }, { document: 2, page: 3, section: "Dose table" });
    expect(rows().at(-1)).toMatchObject({ recipient_email: "maya.patel@example.com", title: "New feedback", body: "Sarah Chen commented on Document 2, page 3 (Dose table) of Dose Table Review." });
    await notifyCommentReply(deps, skill, { id: "c1", author_email: "sarah.chen@example.com" } as never, { email: "maya.patel@example.com", name: "Maya Patel" }, "resolved");
    expect(rows().at(-1)).toMatchObject({ recipient_email: "sarah.chen@example.com", title: "Comment resolved" });
  });
});
