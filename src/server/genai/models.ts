import { GenAIError } from "./vertex";
import {
  CHAT_MODELS,
  CHAT_MODEL_ALIASES,
  CLAUDE_MODELS,
  DEFAULT_CHAT_MODEL,
  DEFAULT_DOCUMENT_MODEL,
  DOCUMENT_MODELS,
} from "@/shared/api/models";

// Re-exported so existing callers (`@/server/genai/models`) see no difference;
// the lists themselves live in `@/shared/api/models`, the one place the
// browser and server both read them from.
export { CHAT_MODELS, CLAUDE_MODELS, DEFAULT_CHAT_MODEL, DOCUMENT_MODELS, DEFAULT_DOCUMENT_MODEL };

const MODEL_ID = /^[A-Za-z0-9._-]+$/;

// The chat model id to call: a Gemini chat model or a Claude model, by Vertex's id (an earlier picker's id is
// mapped to it). Anything else is refused with 400.
export function requireChatModel(id: string): string {
  const requested = id.trim();
  if (!MODEL_ID.test(requested)) {
    throw new GenAIError(400, "That model id is not valid.");
  }
  const model = CHAT_MODEL_ALIASES[requested] ?? requested;
  if (model in CLAUDE_MODELS) return model;
  if (!(CHAT_MODELS as readonly string[]).includes(model)) {
    throw new GenAIError(400, "That model is not available on this project.");
  }
  return model;
}

export function resolveDocumentModel(requested: string, configured: string): string {
  const trimmed = requested.trim();
  if (trimmed === "") return configured;
  if (!(DOCUMENT_MODELS as readonly string[]).includes(trimmed)) {
    throw new GenAIError(400, "That model is not available for test documents.");
  }
  return trimmed;
}
