// The platform help assistant: a stateless, one-shot Gemini call (not ADK,
// not the Skill Creator).
import { describe, expect, it, vi } from "vitest";
import { GenAIError, MemoryGenAI } from "@/server/genai/vertex";
import { SYSTEM, assistantReply, fallback } from "@/server/assistant/chat";
import type { AssistantChatRequest } from "@/shared/api/chat";
import type { User } from "@/server/users/store";
import { testConfig } from "../support/env";

function user(overrides: Partial<User> = {}): User {
  return {
    email: "maya.patel@example.com",
    name: "Maya Patel",
    persona: "skills-creator",
    role: "Skills Creator",
    initials: "MP",
    status: "active",
    sub: "",
    ...overrides,
  };
}

function body(overrides: Partial<AssistantChatRequest> = {}): AssistantChatRequest {
  return { message: "How do I publish a skill?", page_context: "", history: [], ...overrides };
}

function deps(genai: MemoryGenAI) {
  return { genai, config: testConfig() };
}

describe("SYSTEM", () => {
  it("is the platform knowledge prompt", () => {
    expect(
      SYSTEM.startsWith("You are the DocGen AI Assistant, a helpful platform guide embedded in\nDocGen."),
    ).toBe(true);
    expect(SYSTEM).toContain("=== PLATFORM KNOWLEDGE ===");
    expect(SYSTEM).toContain("=== NAVIGATION (internal use only — never repeat these paths to the user) ===");
    expect(SYSTEM).toContain("=== KEY CONCEPTS ===");
    expect(SYSTEM).toContain("=== WRITING DOMAIN ===");
    expect(SYSTEM).toContain("=== RULES ===");
    // The two backtick-quoted example lines, verbatim including the em dashes.
    expect(SYSTEM).toContain(
      "- ALWAYS format your reply as 2–3 bullet points using this exact pattern: `- **Action** — one short clause.`",
    );
    expect(SYSTEM).toContain(
      "- Every bullet starts with a bold verb phrase, then an em dash, then a concise result. Example: `- **Open Skill Studio** — browse every published skill in one place.`",
    );
    expect(
      SYSTEM.endsWith(
        '- Only add a plain-text line "Verify before use in a regulated output." for medical-writing questions. Never otherwise.',
      ),
    ).toBe(true);
    // No leading/trailing whitespace on the block.
    expect(SYSTEM).toBe(SYSTEM.trim());
  });
});

describe("assistantReply", () => {
  it("returns the canned greeting for a blank message without calling the model", async () => {
    const genai = new MemoryGenAI();
    const result = await assistantReply(deps(genai), user(), body({ message: "   " }));
    expect(result).toEqual({ reply: "What would you like help with?", live: true });
    expect(genai.requests).toHaveLength(0);
  });

  it("builds systemInstruction as SYSTEM + userBlock + contextBlock, with an empty context block when page_context is blank", async () => {
    const genai = new MemoryGenAI();
    genai.script("- **Open DocGen** — generate a document.");
    await assistantReply(
      deps(genai),
      user({ name: "Maya Patel", persona: "skills-creator" }),
      body({ message: "hi", page_context: "   " }),
    );
    expect(genai.requests[0].systemInstruction).toBe(
      `${SYSTEM}\n\n=== CURRENT USER ===\nName: Maya Patel, Persona: skills-creator`,
    );
  });

  it("appends the context block only when page_context is non-blank", async () => {
    const genai = new MemoryGenAI();
    genai.script("- **Open DocGen** — generate a document.");
    await assistantReply(
      deps(genai),
      user({ name: "Sarah Chen", persona: "document-creator" }),
      body({ message: "hi", page_context: "/docgen: New document" }),
    );
    expect(genai.requests[0].systemInstruction).toBe(
      `${SYSTEM}\n\n=== CURRENT USER ===\nName: Sarah Chen, Persona: document-creator\n\n=== CURRENT PAGE CONTEXT ===\n/docgen: New document`,
    );
  });

  it("trims history to the last 12 turns, maps agent→model and everything else→user, drops blank turns, and sends the new message as its own final user turn", async () => {
    const genai = new MemoryGenAI();
    genai.script("ok");
    const history = Array.from({ length: 15 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "agent", text: `turn-${i}` }));
    history.splice(5, 0, { role: "user", text: "   " }); // a blank turn inside the kept window, dropped
    await assistantReply(deps(genai), user(), body({ message: "the question", history }));

    const request = genai.requests[0];
    // last 12 of the 16-entry history (after inserting the blank one), minus the blank one.
    const kept = history.slice(-12).filter((t) => t.text.trim());
    expect(request.history).toEqual(
      kept.map((t) => ({ role: t.role === "agent" ? "model" : "user", parts: [{ text: t.text }] })),
    );
    // includes at least one "agent"→"model" turn and one "user" turn, so the mapping is actually exercised.
    expect(request.history?.some((t) => t.role === "model")).toBe(true);
    expect(request.history?.some((t) => t.role === "user")).toBe(true);
    // the new message is not in `history` - it is `contents`, its own final user turn.
    expect(request.contents).toEqual([{ text: "the question" }]);
  });

  it("calls the model with temperature 0.4, maxOutputTokens 1024, the configured assistant model and a 25s timeout", async () => {
    const genai = new MemoryGenAI();
    genai.script("- **Open Home** — see your landing page.");
    await assistantReply(deps(genai), user(), body());
    expect(genai.requests[0]).toMatchObject({
      model: "gemini-3.8-flash",
      temperature: 0.4,
      maxOutputTokens: 1024,
      timeoutMs: 25_000,
    });
  });

  it("returns a live scripted reply on success", async () => {
    const genai = new MemoryGenAI();
    genai.script("- **Open Skill Studio** — browse every published skill in one place.");
    const result = await assistantReply(deps(genai), user(), body({ message: "navigate to skills" }));
    expect(result).toEqual({
      reply: "- **Open Skill Studio** — browse every published skill in one place.",
      live: true,
    });
  });

  it("falls back with live:false on any model error", async () => {
    const genai = new MemoryGenAI();
    genai.script(new Error("boom"));
    const result = await assistantReply(deps(genai), user(), body({ message: "How do I publish a skill?" }));
    expect(result.live).toBe(false);
    expect(result.reply).toBe(fallback("How do I publish a skill?", "", user()));
  });

  it("falls back with live:false on a model timeout (no 504 surfaced)", async () => {
    const genai = new MemoryGenAI();
    genai.script(new GenAIError(504, "timeout"));
    const result = await assistantReply(deps(genai), user(), body({ message: "How do I test a skill?" }));
    expect(result.live).toBe(false);
    expect(result.reply).toBe(fallback("How do I test a skill?", "", user()));
  });

  it("falls back with live:false when the model returns an empty reply", async () => {
    const genai = new MemoryGenAI();
    genai.script("   ");
    const result = await assistantReply(deps(genai), user(), body({ message: "create a new document" }));
    expect(result.live).toBe(false);
    expect(result.reply).toBe(fallback("create a new document", "", user()));
  });

  it("logs the raw model failure (module/model/status) instead of silently swallowing it", async () => {
    const genai = new MemoryGenAI();
    const secret = "Permission denied on resource '//aiplatform.googleapis.com/projects/my-project'";
    genai.script(new Error(secret));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await assistantReply(
      deps(genai),
      user(),
      body({ message: "USER_TEXT_MARKER how do I publish a skill?", page_context: "PAGE_CONTEXT_MARKER" }),
    );
    expect(result.live).toBe(false);
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(secret);
    expect(logged[0]).toContain("gemini-3.8-flash");
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("PAGE_CONTEXT_MARKER");
  });
});

describe("fallback", () => {
  const u = user();

  it("matches navigation keywords", () => {
    for (const q of [
      "How do I navigate to skills?",
      "where is the library",
      "how do i find notifications",
      "please open docgen",
    ]) {
      expect(fallback(q, "", u)).toBe(
        "Use the left rail to navigate:\n" +
          "- **Home** — your landing page\n" +
          "- **Skill Studio** — create, test or browse skills\n" +
          "- **DocGen** — generate and review documents\n" +
          "- **Knowledge** — Sources, Standards alpha and Quality Review\n" +
          "- **Notifications** — bell icon top-right",
      );
    }
  });

  it("matches publish-a-skill keywords", () => {
    expect(fallback("how do I publish my skill", "", u)).toBe(
      "To publish a skill: complete the skill in Skill Studio → Submit for review → a Business Admin reviews and clicks Publish.",
    );
  });

  it("matches test-a-skill keywords", () => {
    expect(fallback("how do I test a skill", "", u)).toBe(
      "SME testing: the skill creator assigns you as a tester. Go to the skill page (/skills/:id), generate a test document, leave comments, then Mark testing complete and record your verdict.",
    );
  });

  it("matches create/new/generate a document keywords", () => {
    for (const q of ["how do I create a document", "start a new document", "generate a document"]) {
      expect(fallback(q, "", u)).toBe("Go to **DocGen → New document**, pick a published skill, and generate.");
    }
  });

  it("falls back to the default canned reply otherwise", () => {
    expect(fallback("what's the weather", "", u)).toBe(
      "I'm your DocGen assistant. I can help with navigation, skill creation, SME testing, document generation, and medical-writing questions. What do you need?",
    );
  });
});
