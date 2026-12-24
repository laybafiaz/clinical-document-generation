import { describe, expect, it } from "vitest";
import { GenAIError } from "@/server/genai/vertex";
import { CHAT_MODELS, CLAUDE_MODELS, DOCUMENT_MODELS, requireChatModel, resolveDocumentModel } from "@/server/genai/models";
import { GEMINI_MODEL_LABELS } from "@/shared/api/models";

const code = (fn: () => unknown) => { try { fn(); return null; } catch (e) { const err = e as GenAIError; return [err.status, err.message]; } };

describe("model lists", () => {
  it("accepts every chat model and refuses the rest with the previous backend's messages", () => {
    for (const id of CHAT_MODELS) expect(requireChatModel(id)).toBe(id);
    expect(code(() => requireChatModel("gpt-4"))?.[0]).toBe(400);
    expect(code(() => requireChatModel("bad id!"))?.[0]).toBe(400);
  });
  it("accepts every Claude model by Vertex's id, and maps an earlier picker's id to it", () => {
    for (const id of Object.keys(CLAUDE_MODELS)) expect(requireChatModel(id)).toBe(id);
    expect(requireChatModel("claude-opus-5.5")).toBe("claude-opus-5-5");
    expect(code(() => requireChatModel("claude-3-unknown"))?.[0]).toBe(400);
  });
  it("sends Gemini 3.1 Pro as the id Vertex serves, gemini-3.1-pro-preview, even when an earlier picker sent gemini-3.1-pro", () => {
    expect(CHAT_MODELS).toContain("gemini-3.1-pro-preview");
    expect(CHAT_MODELS).not.toContain("gemini-3.1-pro");
    expect(requireChatModel("gemini-3.1-pro")).toBe("gemini-3.1-pro-preview");
  });
  it("offers only the Gemini chat models dev01's Vertex serves, each with a label", () => {
    expect([...CHAT_MODELS]).toEqual([
      "gemini-3.8-flash",
      "gemini-3.1-pro-preview",
      "gemini-3.7-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
    ]);
    for (const id of CHAT_MODELS) expect(GEMINI_MODEL_LABELS[id]).toBeTruthy();
    for (const id of ["gemini-4-argon", "gemini-4-argon-preview", "gemini-3.5-flash-lite"]) expect(code(() => requireChatModel(id))?.[0]).toBe(400);
  });
  it("resolves document models: blank → configured, unknown → 400", () => {
    expect(resolveDocumentModel("", "gemini-3.8-flash")).toBe("gemini-3.8-flash");
    for (const id of DOCUMENT_MODELS) expect(resolveDocumentModel(id, "x")).toBe(id);
    expect(code(() => resolveDocumentModel("gemini-3.1-pro", "gemini-3.8-flash"))).toEqual([400, "That model is not available for test documents."]);
  });
});
