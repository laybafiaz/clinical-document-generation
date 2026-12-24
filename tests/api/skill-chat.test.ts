import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { SkillRecord } from "@/shared/api/skills";
import { POST as start } from "../../src/app/api/skill-sessions/route";
import { GET as listMessages, POST as sendMessage } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const clock = 1_700_000_000_000;

beforeEach(async () => {
  genai = new MemoryGenAI();
  db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai, now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function startSession(cookie: string) {
  const response = await start(request("/api/skill-sessions", "POST", cookie, {}));
  return response.json();
}

function post(sessionId: string, cookie: string, body: unknown) {
  return sendMessage(request(`/api/skill-sessions/${sessionId}/messages`, "POST", cookie, body), withParams({ sessionId }));
}

describe("POST /api/skill-sessions/{sessionId}/messages", () => {
  it("runs a live chat turn, persists two versions and returns the assembled response", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    expect(db.rows.get("skill_versions")).toHaveLength(1);

    // The question the reply ends with is the turn's ask: a question in prose with no ask is removed.
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose. What should we call this skill?", description: "A deviation report.", asks: [{ item: "name", question: "What should we call this skill?", why_it_matters: "The name is how colleagues find it." }] }));

    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "It writes a deviation report.", model: "gemini-2.5-flash" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.assistant_message).toContain("Captured the purpose. What should we call this skill?");
    expect(body.live).toBe(true);
    expect(body.session_id).toBe(session.session_id);
    expect(body.skill_id).toBe(session.skill_id);
    expect(body.model).toBe("gemini-2.5-flash");
    expect(body.skill.messages.map((m: { role: string; text: string }) => m.role)).toEqual(["user", "assistant"]);
    expect(body.skill.messages[0].text).toBe("It writes a deviation report.");

    expect(db.rows.get("skill_versions")).toHaveLength(3);
  });

  it("says once, in the reply and the record alike, that a name another skill has was not used", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "deviation-report", name: "Deviation Report", owner: roster.maya.email, description: "Writes deviations." }), [], { writeKind: "manual_save", createdBy: "" });
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(JSON.stringify({ assistant_message: "I've named the skill Deviation Report. What sections should it have?", name: "Deviation Report", asks: [{ item: "outline", question: "What sections should it have?", why_it_matters: "The sections are what the drafter writes." }] }));
    const body = await (await post(session.session_id, roster.cookie(roster.maya), { text: "Call it Deviation Report.", model: "gemini-2.5-flash" })).json();
    expect(body.assistant_message).toMatch(/^A skill named "Deviation Report" already exists, so I kept this skill's name as it was\. What would you like to call it instead\?\n\nWhat sections should it have\?/);
    expect(body.assistant_message).not.toContain("I've named");
    expect(body.skill).toMatchObject({ name_conflict: "Deviation Report", duplicate_of: "Deviation Report" });
    expect(body.skill.name).not.toBe("Deviation Report");
  });

  it("alerts the creator when the purpose they give is the same as a skill they can see", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "nco", name: "Nonclinical Overview", owner: roster.maya.email, description: "Writes the nonclinical overview for a submission." }), [], { writeKind: "manual_save", createdBy: "" });
    await deps.skills.append(SkillRecord.parse({ id: "hidden", name: "Someone Else's Draft", owner: "other@example.com", description: "Writes a deviation report." }), [], { writeKind: "manual_save", createdBy: "" });
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose.", description: "Writes the Nonclinical Overview for a submission" }));
    const twin = await (await post(session.session_id, roster.cookie(roster.maya), { text: "It writes the nonclinical overview for a submission.", model: "gemini-2.5-flash" })).json();
    expect(twin.assistant_message).toContain('A skill with the same purpose already exists: "Nonclinical Overview", one of your skills.');
    // Another creator's draft is never named.
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose.", description: "Writes a deviation report." }));
    const other = await (await post(session.session_id, roster.cookie(roster.maya), { text: "It writes a deviation report.", model: "gemini-2.5-flash" })).json();
    expect(other.assistant_message).not.toContain("same purpose");
  });

  it("rejects an unknown model with 400 before calling the model", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "hello", model: "gemini-9000" });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_model");
    expect(genai.requests).toHaveLength(0);
  });

  it("answers with a Claude model, and stores the id Vertex knows when the picker sent an earlier one", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(JSON.stringify({ assistant_message: "Hello from Claude." }));
    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "hello", model: "claude-opus-5.5" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ model: "claude-opus-5-5", live: true });
    expect(body.assistant_message).toContain("Hello from Claude.");
    expect(genai.requests[0].model).toBe("claude-opus-5-5");
  });

  it("falls back to 502 assistant_unavailable when the model fails and there are no documents to draft from, but keeps the user's line", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(new Error("boom"));

    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "please draft a skill", model: "gemini-2.5-flash" });
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("assistant_unavailable");

    const after = await listMessages(request(`/api/skill-sessions/${session.session_id}/messages`, "GET", roster.cookie(roster.maya)), withParams({ sessionId: session.session_id }));
    const stored = await after.json();
    expect(stored.messages).toEqual([{ role: "user", text: "please draft a skill", created_at: new Date(clock).toISOString() }]);
  });

  it("never shows the model's reply: an invalid-JSON reply with no documents answers 502 assistant_unavailable with the fixed message", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script("NOT_JSON_MARKER Sure! Here is the skill you asked for, in prose.");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "please draft a skill", model: "gemini-2.5-flash" });
    const text = await response.text();
    errorSpy.mockRestore();

    expect(response.status).toBe(502);
    expect(text).not.toContain("NOT_JSON_MARKER");
    expect(JSON.parse(text)).toEqual({ error: { code: "assistant_unavailable", message: "The assistant is unavailable right now." } });
  });

  it("logs exactly one invalid_json line for that turn, with neither the user's text nor the model's reply", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script("NOT_JSON_MARKER Sure! Here is the skill you asked for, in prose.");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "USER_TEXT_MARKER please draft a skill", model: "gemini-2.5-flash" });
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();

    expect(response.status).toBe(502);
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({ skillId: session.skill_id, model: "gemini-2.5-flash", reason: "invalid_json" });
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("NOT_JSON_MARKER");
  });

  it("answers the fixed message when reading an attached document fails, before the model call and in the offline draft", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    const record = (await deps.skills.get(session.skill_id))!;
    record.files = [{ id: "f1", name: "notes.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }];
    await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
    vi.spyOn(deps.objects, "readBytes").mockRejectedValue(new Error("STORAGE_MARKER gs://my-bucket/skills/x/documents/notes.md: 403"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await post(session.session_id, roster.cookie(roster.maya), { text: "please draft a skill", model: "gemini-2.5-flash" });
    const text = await response.text();
    errorSpy.mockRestore();

    expect(response.status).toBe(502);
    expect(text).not.toContain("STORAGE_MARKER");
    expect(JSON.parse(text)).toEqual({ error: { code: "assistant_unavailable", message: "The assistant is unavailable right now." } });
    expect(genai.requests).toHaveLength(0);
  });

  it("does not duplicate the user line on a retry of the same text", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(new Error("boom"));
    await post(session.session_id, roster.cookie(roster.maya), { text: "hello there", model: "gemini-2.5-flash" });

    genai.script(JSON.stringify({ assistant_message: "Got it, thanks." }));
    const retried = await post(session.session_id, roster.cookie(roster.maya), { text: "hello there", model: "gemini-2.5-flash", retry: true });
    expect(retried.status).toBe(200);
    const body = await retried.json();
    const roles = body.skill.messages.map((m: { role: string }) => m.role);
    expect(roles.filter((r: string) => r === "user")).toHaveLength(1);
    expect(roles.filter((r: string) => r === "assistant")).toHaveLength(1);
  });

  it("refuses another user's session with 403 session_forbidden", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    await deps.users.append({ ...roster.maya, email: "other.creator@example.com", name: "Other Creator" }, "seed");
    const other = { ...roster.maya, email: "other.creator@example.com", name: "Other Creator" };
    const response = await post(session.session_id, roster.cookie(other), { text: "hello", model: "gemini-2.5-flash" });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("session_forbidden");
  });

  it("still touches the session after a turn, through persistSkill alone (no separate touch call in the route)", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    const before = await deps.sessions.get(session.session_id);
    // The question the reply ends with is the turn's ask: a question in prose with no ask is removed.
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose. What should we call this skill?", description: "A deviation report.", asks: [{ item: "name", question: "What should we call this skill?", why_it_matters: "The name is how colleagues find it." }] }));
    await post(session.session_id, roster.cookie(roster.maya), { text: "It writes a deviation report.", model: "gemini-2.5-flash" });
    const after = await deps.sessions.get(session.session_id);
    expect(after?.summary).not.toBe(before?.summary);
  });

  it("logs one request-id/principal/skill/model/latency/live line, and never the message text", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose. What should we call this skill?" }));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const secretMessage = "super-secret-skill-detail";
    const response = await post(session.session_id, roster.cookie(roster.maya), { text: secretMessage, model: "gemini-2.5-flash" });
    expect(response.status).toBe(200);
    const logged = logSpy.mock.calls.map((args) => String(args[0]));
    expect(logged.some((line) => line.includes(roster.maya.email))).toBe(true);
    expect(logged.some((line) => line.includes(session.skill_id))).toBe(true);
    expect(logged.some((line) => line.includes("gemini-2.5-flash"))).toBe(true);
    expect(logged.some((line) => /"live"\s*:\s*true/.test(line))).toBe(true);
    for (const line of logged) {
      expect(line).not.toContain(secretMessage);
      expect(line).not.toContain("Captured the purpose");
    }
    logSpy.mockRestore();
  });

  it("answers a second Send while a turn runs with 409 skill_busy; the first completes and one user line is stored", async () => {
    const session = await startSession(roster.cookie(roster.maya));
    let release!: (reply: string) => void;
    genai.script(() => new Promise<string>((resolve) => (release = resolve)));

    const first = post(session.session_id, roster.cookie(roster.maya), { text: "first message", model: "gemini-2.5-flash" });
    await vi.waitFor(() => expect(genai.requests).toHaveLength(1)); // the first turn holds the skill and waits on the model
    const second = await post(session.session_id, roster.cookie(roster.maya), { text: "second message", model: "gemini-2.5-flash" });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: { code: "skill_busy", message: "Another change to this skill is still running. Try again when it finishes." } });

    release(JSON.stringify({ assistant_message: "Got it." }));
    expect((await first).status).toBe(200);
    const stored = await (await listMessages(request(`/api/skill-sessions/${session.session_id}/messages`, "GET", roster.cookie(roster.maya)), withParams({ sessionId: session.session_id }))).json();
    expect(stored.messages.filter((m: { role: string }) => m.role === "user").map((m: { text: string }) => m.text)).toEqual(["first message"]);
  });

  it("refuses a non-creator with 403", async () => {
    const response = await post("sks-nonexistent", roster.cookie(roster.jordan), { text: "hello", model: "gemini-2.5-flash" });
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toBe("You do not have permission to create a skill.");
  });
});
