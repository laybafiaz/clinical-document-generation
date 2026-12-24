import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { attachSession, resumeSession, sessionForSkill, sessionSummary, touchSession } from "@/server/skill-sessions/service";
import type { User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";

const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const skill = (id: string, over: Record<string, unknown> = {}) => SkillRecord.parse({ id, name: id, owner: maya.email, ...over });

function deps(): Deps & { tick: (ms: number) => void } {
  let clock = 1_000;
  const d = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date(clock) });
  return Object.assign(d, { tick: (ms: number) => (clock += ms) });
}

describe("session rules", () => {
  it("summarises a skill the way the previous backend did", () => {
    expect(sessionSummary(skill("a", { conversation_summary: "x".repeat(300) }))).toBe(`${"x".repeat(237)}...`);
    expect(sessionSummary(skill("a", { description: "Dose tables." }))).toBe("Dose tables.");
    expect(sessionSummary(skill("a", { name: "Dose Table Review" }))).toBe("Dose Table Review");
    expect(sessionSummary(skill("a", { name: "Untitled skill 2" }))).toBe("New skill session");
  });
  it("attaches one session per skill, pauses the owner's other active sessions, and finds it again", async () => {
    const d = deps();
    const first = await attachSession(d, maya, skill("a"));
    expect(first.id).toMatch(/^sks-[0-9a-f]{16}$/);
    d.tick(1);
    const second = await attachSession(d, maya, skill("b", { description: "B." }));
    expect(second.summary).toBe("B.");
    expect((await d.sessions.get(first.id))?.status).toBe("paused");
    expect((await attachSession(d, maya, skill("a"))).id).toBe(first.id);
    expect((await sessionForSkill(d, skill("b")))?.id).toBe(second.id);
    expect(await sessionForSkill(d, skill("zzz"))).toBeUndefined();
  });
  it("touching re-activates a session and completes it when the skill is published", async () => {
    const d = deps();
    const a = await attachSession(d, maya, skill("a"));
    const b = await attachSession(d, maya, skill("b"));
    expect((await d.sessions.get(a.id))?.status).toBe("paused");
    d.tick(5);
    const touched = await touchSession(d, skill("a", { description: "Now described." }));
    expect(touched).toMatchObject({ id: a.id, status: "active", summary: "Now described.", lastActiveAt: new Date(1_005) });
    expect((await d.sessions.get(b.id))?.status).toBe("paused");
    await touchSession(d, skill("a", { status: "published" }));
    expect((await d.sessions.get(a.id))?.status).toBe("completed");
    d.tick(5);
    await touchSession(d, skill("a", { status: "draft" }));
    expect((await d.sessions.get(a.id))?.status).toBe("completed"); // a completed session stays completed
    expect(await touchSession(d, skill("none"))).toBeUndefined();
  });
  it("resuming updates the activity time and re-activates unless completed", async () => {
    const d = deps();
    const a = await attachSession(d, maya, skill("a"));
    await attachSession(d, maya, skill("b"));
    d.tick(7);
    const resumed = await resumeSession(d, (await d.sessions.get(a.id))!);
    expect(resumed).toMatchObject({ status: "active", lastActiveAt: new Date(1_007) });
  });
});
