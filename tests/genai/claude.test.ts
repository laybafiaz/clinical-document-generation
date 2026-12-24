// Claude through Vertex's Anthropic endpoint (server/genai/vertex.ts): the Messages API request built from a
// GenerateRequest, the schema Claude's structured output takes, and the reply read back. No call leaves the process.
import { describe, expect, it } from "vitest";
import { TURN_JSON_SCHEMA } from "@/server/skill-sessions/chat";
import { CLAUDE_LOCATIONS, VertexGenAI, bytesPart, claudeReply, claudeRequest, claudeSchema, isClaudeModel, textPart } from "@/server/genai/vertex";

const SCHEMA = { type: "object", properties: { assistant_message: { type: "string", maxLength: 10 }, tags: { type: "array", items: { type: "string" }, maxItems: 3 } }, required: ["assistant_message"] };

describe("claudeRequest", () => {
  it("sends the system instruction, the turn's text, images and PDFs, and asks for JSON in the request's schema", () => {
    const request = claudeRequest({
      model: "claude-opus-5-5",
      systemInstruction: "You build skills.",
      contents: [textPart("Draft a skill."), bytesPart(Buffer.from("png"), "image/png"), bytesPart(Buffer.from("%PDF"), "application/pdf"), bytesPart(Buffer.from("notes"), "text/markdown")],
      temperature: 0.2,
      maxOutputTokens: 16384,
      responseJsonSchema: SCHEMA,
      timeoutMs: 1000,
    });
    expect(request).toMatchObject({ model: "claude-opus-5-5", system: "You build skills.", max_tokens: 16384, output_config: { format: { type: "json_schema", schema: claudeSchema(SCHEMA) } } });
    expect(request).not.toHaveProperty("temperature");
    expect(request.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Draft a skill." },
          { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("png").toString("base64") } },
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from("%PDF").toString("base64") } },
          { type: "text", text: "notes" },
        ],
      },
    ]);
  });

  it("sends earlier turns as user and assistant, and no format for a plain request", () => {
    const request = claudeRequest({
      model: "claude-sonnet-5",
      systemInstruction: "",
      history: [
        { role: "user", parts: [textPart("Hi")] },
        { role: "model", parts: [textPart("Hello")] },
      ],
      contents: [textPart("And now?")],
      timeoutMs: 1000,
    });
    expect(request.messages.map((turn) => turn.role)).toEqual(["user", "assistant", "user"]);
    expect(request).not.toHaveProperty("output_config");
    expect(request.max_tokens).toBe(8192);
  });

  it("names an attachment Claude cannot read instead of failing the turn", () => {
    const [turn] = claudeRequest({ model: "claude-haiku-4-5", systemInstruction: "", contents: [bytesPart(Buffer.from("x"), "video/mp4")], timeoutMs: 1 }).messages;
    expect(turn.content).toEqual([{ type: "text", text: "[An attached video/mp4 file was not sent: this model does not read that type.]" }]);
  });
});

describe("claudeSchema", () => {
  it("drops the limits Claude's structured output refuses and closes every object", () => {
    expect(claudeSchema(SCHEMA)).toEqual({
      type: "object",
      properties: { assistant_message: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
      required: ["assistant_message"],
      additionalProperties: false,
    });
  });

  it("keeps a property named like a limit, and leaves no limit anywhere in the Skill Builder's schema", () => {
    expect(claudeSchema({ type: "object", properties: { format: { type: "string" } } })).toEqual({ type: "object", properties: { format: { type: "string" } }, additionalProperties: false });
    expect(JSON.stringify(claudeSchema(TURN_JSON_SCHEMA))).not.toMatch(/"(maxItems|minItems|maxLength|minLength|default)":/);
  });
});

describe("claudeReply", () => {
  it("joins the message's text blocks", () => {
    expect(claudeReply([{ type: "text", text: '{"assistant_message":' }, { type: "text", text: '"Done."}' }])).toBe('{"assistant_message":"Done."}');
    expect(claudeReply([{ type: "thinking" }])).toBe("");
  });
});

describe("where Claude is called", () => {
  it("is a Claude model by id, and only at global, us or eu", () => {
    expect(isClaudeModel("claude-opus-5-5")).toBe(true);
    expect(isClaudeModel("gemini-3.8-flash")).toBe(false);
    expect([...CLAUDE_LOCATIONS].sort()).toEqual(["eu", "global", "us"]);
    const regional = new VertexGenAI("p", "us-east4") as unknown as { claudeLocation: string };
    expect(regional.claudeLocation).toBe("global");
    const multi = new VertexGenAI("p", "us") as unknown as { claudeLocation: string };
    expect(multi.claudeLocation).toBe("us");
  });
});
