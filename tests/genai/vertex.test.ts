import { describe, expect, it } from "vitest";
import { MemoryGenAI, bytesPart, textPart } from "@/server/genai/vertex";

describe("MemoryGenAI", () => {
  it("replays scripted replies in order, records requests, and throws scripted errors", async () => {
    const genai = new MemoryGenAI();
    genai.script("first"); genai.script(new Error("boom")); genai.script((r) => `echo:${r.model}`);
    expect(await genai.generate({ model: "m", systemInstruction: "s", contents: [textPart("hi")], timeoutMs: 1000 })).toBe("first");
    await expect(genai.generate({ model: "m", systemInstruction: "s", contents: [], timeoutMs: 1000 })).rejects.toThrow("boom");
    expect(await genai.generate({ model: "g", systemInstruction: "s", contents: [], timeoutMs: 1000 })).toBe("echo:g");
    expect(genai.requests).toHaveLength(3);
  });
  it("builds inline parts as base64 with the mime type", () => {
    expect(bytesPart(Buffer.from("abc"), "application/pdf")).toEqual({ inlineData: { mimeType: "application/pdf", data: "YWJj" } });
  });
});
