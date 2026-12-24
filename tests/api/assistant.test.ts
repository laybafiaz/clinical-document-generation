import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { asksToCreateSkill, fallback, NO_SKILL_PERMISSION_REPLY } from "@/server/assistant/chat";
import { POST as chat } from "../../src/app/api/assistant/chat/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { genai });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

function post(cookie: string, body: unknown) {
  return chat(request("/api/assistant/chat", "POST", cookie, body));
}

describe("POST /api/assistant/chat", () => {
  it("requires a signed-in user", async () => {
    const response = await chat(new Request("http://localhost:3001/api/assistant/chat", { method: "POST", headers: { origin: "http://localhost:3001", "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) }));
    expect(response.status).toBe(401);
  });

  it("validates the request body against the schema (message is required)", async () => {
    const response = await post(roster.cookie(roster.maya), { page_context: "" });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("invalid_request");
    expect(genai.requests).toHaveLength(0);
  });

  it("tells someone who cannot create skills so, without steps, and still answers a creator from the model", async () => {
    const asked = await post(roster.cookie(roster.sarah), { message: "How do I create a new skill?", page_context: "", history: [] });
    expect(await asked.json()).toEqual({ reply: NO_SKILL_PERMISSION_REPLY });
    expect(NO_SKILL_PERMISSION_REPLY).toContain("You do not have permission to create a skill");
    expect(genai.requests).toHaveLength(0);
    genai.script("- **Open Skill Studio** — press Create New Skill.");
    const creator = await post(roster.cookie(roster.maya), { message: "How do I create a new skill?", page_context: "", history: [] });
    expect((await creator.json()).reply).toBe("- **Open Skill Studio** — press Create New Skill.");
    expect(asksToCreateSkill("are there any new skills published this week?")).toBe(false);
    expect(asksToCreateSkill("can I build a skill for dose tables")).toBe(true);
  });

  it("returns a live reply from the model, and only the reply field", async () => {
    genai.script("- **Open Skill Studio** — browse every published skill in one place.");
    const response = await post(roster.cookie(roster.maya), { message: "navigate to skills", page_context: "", history: [] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reply: "- **Open Skill Studio** — browse every published skill in one place." });
  });

  it("falls back to the canned reply (still 200) when the model errors, without ever surfacing a 504", async () => {
    genai.script(new Error("boom"));
    const response = await post(roster.cookie(roster.maya), { message: "how do I publish a skill", page_context: "", history: [] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reply: fallback("how do I publish a skill", "", roster.maya) });
  });

  it("accepts a request with history and page_context, matching the ChatRequest shape", async () => {
    genai.script("ok");
    const response = await post(roster.cookie(roster.maya), {
      message: "hi",
      page_context: "/docgen",
      history: [
        { role: "user", text: "earlier question" },
        { role: "agent", text: "earlier answer" },
      ],
    });
    expect(response.status).toBe(200);
    expect(genai.requests).toHaveLength(1);
  });

  it("logs request id, principal, model id, latency and live, and never the message, history, context or reply", async () => {
    genai.script("- **Open Home** — see your landing page.");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const secretMessage = "super-secret-question-text";
    const response = await post(roster.cookie(roster.maya), { message: secretMessage, page_context: "secret-context", history: [] });
    expect(response.status).toBe(200);
    const logged = logSpy.mock.calls.map((args) => String(args[0]));
    expect(logged.some((line) => line.includes(roster.maya.email))).toBe(true);
    expect(logged.some((line) => line.includes("gemini-3.8-flash"))).toBe(true);
    expect(logged.some((line) => /"live"\s*:\s*true/.test(line))).toBe(true);
    for (const line of logged) {
      expect(line).not.toContain(secretMessage);
      expect(line).not.toContain("secret-context");
      expect(line).not.toContain("Open Home");
    }
    logSpy.mockRestore();
  });
});
