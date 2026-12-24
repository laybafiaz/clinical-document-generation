// Accepting a held change by id through the chat route (a suggestion card's accept action): the request may carry no
// message, and the change the last reply held is applied before the turn runs.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { POST as start } from "../../src/app/api/skill-sessions/route";
import { POST as sendMessage } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai, now: () => new Date(1_700_000_000_000) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const post = (sessionId: string, body: unknown) =>
  sendMessage(request(`/api/skill-sessions/${sessionId}/messages`, "POST", roster.cookie(roster.maya), body), withParams({ sessionId }));

describe("POST /api/skill-sessions/{sessionId}/messages with accept", () => {
  it("applies a held change named by id when the request has no message, and refuses an id no longer open", async () => {
    const session = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    genai.script(JSON.stringify({ assistant_message: "It writes a protocol.", document_type: "Protocol" }));
    expect((await post(session.session_id, { text: "It writes a protocol.", model: "gemini-2.5-flash" })).status).toBe(200);

    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Protocol synopsis" }));
    const held = await (await post(session.session_id, { text: "add a safety section", model: "gemini-2.5-flash" })).json();
    expect(held.skill.document_type).toBe("Protocol");
    const pending = held.messages.at(-1).pending_confirmations;
    expect(pending).toEqual([expect.objectContaining({ field: "document_type", to: "Protocol synopsis", status: "open" })]);

    genai.script(JSON.stringify({ assistant_message: "Changed the document type." }));
    const response = await post(session.session_id, { text: "", model: "gemini-2.5-flash", accept: [pending[0].id] });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skill.document_type).toBe("Protocol synopsis");
    expect(body.messages.at(-2)).toMatchObject({ role: "user", text: 'Accepted: change the document type from "Protocol" to "Protocol synopsis".' });

    const again = await post(session.session_id, { text: "", model: "gemini-2.5-flash", accept: [pending[0].id] });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("proposal_not_open");
  });
});

describe("POST /api/skill-sessions/{sessionId}/messages with decline", () => {
  it("declines one held change by id with no message, leaves the field as it was, and writes the colleague's line", async () => {
    const session = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    genai.script(JSON.stringify({ assistant_message: "It writes a protocol.", document_type: "Protocol" }));
    expect((await post(session.session_id, { text: "It writes a protocol.", model: "gemini-2.5-flash" })).status).toBe(200);

    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Protocol synopsis" }));
    const held = await (await post(session.session_id, { text: "add a safety section", model: "gemini-2.5-flash" })).json();
    const pending = held.messages.at(-1).pending_confirmations;

    genai.script(JSON.stringify({ assistant_message: "Kept the document type." }));
    const response = await post(session.session_id, { text: "", model: "gemini-2.5-flash", decline: [pending[0].id] });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skill.document_type).toBe("Protocol");
    expect(body.messages.at(-2)).toMatchObject({ role: "user", text: 'Declined: change the document type from "Protocol" to "Protocol synopsis".' });
    expect(body.messages.at(-3).pending_confirmations[0].status).toBe("declined");

    const again = await post(session.session_id, { text: "", model: "gemini-2.5-flash", decline: [pending[0].id] });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("proposal_not_open");
  });

  it("answers a suggestion that needs no yes only when a card names it", async () => {
    const session = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    const offer = { target: "guardrails", proposal: "Use the standard governance guardrails.", reason: "None are set yet.", evidence_ref: "", requires_confirmation: false };
    genai.script(JSON.stringify({ assistant_message: "It writes a protocol.", document_type: "Protocol", suggestions: [offer] }));
    const first = await (await post(session.session_id, { text: "It writes a protocol.", model: "gemini-2.5-flash" })).json();
    const suggestion = first.messages.at(-1).suggestions.find((item: { proposal: string }) => item.proposal === offer.proposal);
    expect(suggestion).toMatchObject({ status: "open", requires_confirmation: false });

    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const accepted = await post(session.session_id, { text: "", model: "gemini-2.5-flash", accept: [suggestion.id] });
    expect(accepted.status).toBe(200);
    const body = await accepted.json();
    expect(body.messages.at(-2)).toMatchObject({ role: "user", text: "Accepted: Use the standard governance guardrails." });
    expect(body.messages.at(-3).suggestions.find((item: { id: string }) => item.id === suggestion.id).status).toBe("accepted");
  });
});
