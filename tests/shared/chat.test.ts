import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SkillChatRequest, SkillChatResponse } from "@/shared/api/chat";

describe("SkillChatRequest", () => {
  it("defaults retry to false and accept and decline to none", () => {
    expect(SkillChatRequest.parse({ text: "hi", model: "gemini-2.5-flash" })).toEqual({
      text: "hi",
      model: "gemini-2.5-flash",
      retry: false,
      accept: [],
      decline: [],
    });
  });
});

describe("SkillChatResponse", () => {
  it("can be rendered as JSON Schema for the API description", () => {
    const schema = z.toJSONSchema(SkillChatResponse) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining([
        "assistant_message",
        "skill_markdown",
        "name",
        "department",
        "description",
        "instructions",
        "skill_type",
        "sections",
        "verbatim_text",
        "missing_fields",
        "messages",
        "model",
        "live",
        "skill",
        "session_id",
        "skill_id",
      ]),
    );
  });
});
