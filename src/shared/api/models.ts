// The Gemini and Claude model allow-lists this project targets, for the skill
// creation chat, the platform assistant, and test-document generation. This is
// the one place these ids and labels live; both the browser (model picker)
// and server code (request validation) import from here so the two surfaces
// cannot drift apart.

// Gemini models this project is allowed to call for chat (skill-building chat,
// the platform assistant).
export const CHAT_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.1-pro-preview",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
] as const;

// Claude models for chat, called through Vertex's Anthropic endpoint (enabled in Model Garden on dev01,
// 2026-10-09). The ids are Vertex's publisher model ids.
export const CLAUDE_MODELS: Record<string, string> = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5": "Claude Sonnet 5",
  "claude-haiku-4-5": "Claude Haiku 4.5",
};

// Ids an earlier build's picker sent (and a skill may have stored), by the id Vertex knows. Vertex has no
// `gemini-3.1-pro` (404 on dev01, 2026-10-09); the model is `gemini-3.1-pro-preview`.
export const CHAT_MODEL_ALIASES: Record<string, string> = {
  "claude-opus-5.5": "claude-opus-5-5",
  "gemini-3.1-pro": "gemini-3.1-pro-preview",
};

export const DEFAULT_CHAT_MODEL = "gemini-2.5-flash";

// Models the API can call for test documents.
export const DOCUMENT_MODELS = ["gemini-3.8-flash", "gemini-3.1-pro-preview", "gemini-2.5-pro", "gemini-2.5-flash"] as const;

export const DEFAULT_DOCUMENT_MODEL = "gemini-3.8-flash";

// Display labels for the Gemini model ids above (CHAT_MODELS and
// DOCUMENT_MODELS), used by the model pickers in the browser. Claude labels
// are in CLAUDE_MODELS.
export const GEMINI_MODEL_LABELS: Record<string, string> = {
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-3.1-pro": "Gemini 3.1 Pro",
  "gemini-3.1-pro-preview": "Gemini 3.1 Pro",
  "gemini-3.7-flash": "Gemini 3.7 Flash",
  "gemini-3.6-flash": "Gemini 3.6 Flash",
  "gemini-3.5-flash": "Gemini 3.5 Flash",
  "gemini-3.1-flash-lite": "Gemini 3.1 Flash-Lite",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
  "gemini-2.5-pro": "Gemini 2.5 Pro",
};
