import { z } from "zod";
import { SkillDetail, SkillMessage, SkillSection } from "./skills";

export const SkillChatRequest = z.object({
  text: z.string(),
  model: z.string(),
  retry: z.boolean().default(false),
  // Ids of the last reply's pending confirmations or suggestions the colleague accepts (a suggestion card's action).
  // With accept set, text may be empty.
  accept: z.array(z.string().max(32)).max(20).default([]),
  // Ids of the last reply's entries the colleague turns down by card (a card's No or Not now), as `accept` takes them.
  // With decline set, text may be empty.
  decline: z.array(z.string().max(32)).max(20).default([]),
});
export type SkillChatRequest = z.output<typeof SkillChatRequest>;

// `assistant_message` starts empty on this schema; the caller (runUserTurn)
// always overwrites it with the intake-augmented text before it reaches the UI.
export const SkillChatResponse = z.object({
  assistant_message: z.string(),
  skill_markdown: z.string(),
  name: z.string(),
  department: z.string().default(""),
  description: z.string().default(""),
  instructions: z.string().default(""),
  skill_type: z.string().default(""),
  sections: z.array(SkillSection).default([]),
  verbatim_text: z.string().default(""),
  missing_fields: z.array(z.string()).default([]),
  messages: z.array(SkillMessage).default([]),
  model: z.string(),
  live: z.boolean(),
  skill: SkillDetail,
  session_id: z.string().default(""),
  skill_id: z.string().default(""),
});
export type SkillChatResponse = z.output<typeof SkillChatResponse>;

export const AssistantChatTurn = z.object({
  role: z.string(),
  text: z.string(),
});
export type AssistantChatTurn = z.output<typeof AssistantChatTurn>;

export const AssistantChatRequest = z.object({
  message: z.string(),
  page_context: z.string().default(""),
  history: z.array(AssistantChatTurn).default([]),
});
export type AssistantChatRequest = z.output<typeof AssistantChatRequest>;

export const AssistantChatResponse = z.object({
  reply: z.string(),
});
export type AssistantChatResponse = z.output<typeof AssistantChatResponse>;
