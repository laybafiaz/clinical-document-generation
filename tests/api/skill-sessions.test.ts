import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { GET as list, POST as start } from "../../src/app/api/skill-sessions/route";
import { GET as resume } from "../../src/app/api/skill-sessions/[sessionId]/route";
import { GET as messages } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let clock = 1_700_000_000_000;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

describe("skill sessions routes", () => {
  it("starts a session with an untitled draft, pauses the previous one, and lists them newest first", async () => {
    const first = await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}));
    expect(first.status).toBe(201);
    const a = await first.json();
    expect(a).toMatchObject({ status: "active", owner_email: roster.maya.email, skill_name: "Untitled skill", skill_status: "draft", summary: "New skill session" });
    expect(a.skill).toMatchObject({ id: "untitled-skill", name: "Untitled skill", kind: "Orchestrator", model: "demo", session_id: a.session_id, missing_fields: ["name", "description", "instructions"] });
    expect(a.created_at).toBe(new Date(clock).toISOString());
    clock += 1000;
    const second = await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}));
    const b = await second.json();
    expect(b.skill_name).toBe("Untitled skill 2");
    const listed = await list(request("/api/skill-sessions", "GET", roster.cookie(roster.maya)));
    expect((await listed.json()).map((s: { session_id: string; status: string; skill_name: string }) => [s.session_id, s.status, s.skill_name])).toEqual([[b.session_id, "active", "Untitled skill 2"], [a.session_id, "paused", "Untitled skill"]]);
    expect((await start(request("/api/skill-sessions", "POST", roster.cookie(roster.sarah), {}))).status).toBe(403);
    expect((await list(request("/api/skill-sessions", "GET", roster.cookie(roster.jordan)))).status).toBe(403);
  });
  it("resumes an owned session, refuses another user's, and 404s an unknown one", async () => {
    const a = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    clock += 1000;
    const b = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    clock += 1000;
    const resumed = await resume(request(`/api/skill-sessions/${a.session_id}`, "GET", roster.cookie(roster.maya)), withParams({ sessionId: a.session_id }));
    expect(await resumed.json()).toMatchObject({ session_id: a.session_id, status: "active", last_active_at: new Date(clock).toISOString() });
    expect((await deps.sessions.get(b.session_id))?.status).toBe("paused");
    // another creator cannot open it
    await deps.users.append({ ...roster.maya, email: "other.creator@example.com", name: "Other Creator" }, "seed");
    const other = { ...roster.maya, email: "other.creator@example.com", name: "Other Creator" };
    const refused = await resume(request(`/api/skill-sessions/${a.session_id}`, "GET", roster.cookie(other)), withParams({ sessionId: a.session_id }));
    expect([refused.status, (await refused.json()).error.message]).toEqual([403, "You cannot access another user's session."]);
    const missing = await resume(request("/api/skill-sessions/sks-nope", "GET", roster.cookie(roster.maya)), withParams({ sessionId: "sks-nope" }));
    expect([missing.status, (await missing.json()).error.message]).toEqual([404, "Session not found."]);
  });
  it("returns the chat for a session", async () => {
    const a = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    await deps.objects.writeText("skills/untitled-skill/chat.json", JSON.stringify({ messages: [{ role: "user", text: "hi", created_at: "Today 10:00" }] }), "application/json");
    const response = await messages(request(`/api/skill-sessions/${a.session_id}/messages`, "GET", roster.cookie(roster.maya)), withParams({ sessionId: a.session_id }));
    expect(await response.json()).toEqual({ session_id: a.session_id, skill_id: "untitled-skill", messages: [{ role: "user", text: "hi", created_at: "Today 10:00" }] });
  });
});
