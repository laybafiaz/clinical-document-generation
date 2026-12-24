import {
  CHAT_MODELS,
  CLAUDE_MODELS,
  DOCUMENT_MODELS as DOCUMENT_MODEL_IDS,
  GEMINI_MODEL_LABELS,
} from "@/shared/api/models";

export type ChatModelOption = {
  id: string;
  label: string;
  group: string;
};

// Famous chat models that are also on the Dev project allow list.
// The live request drops any id the org policy does not currently allow.
export const FAMOUS_CHAT_MODELS: ChatModelOption[] = [
  ...CHAT_MODELS.map((id) => ({ id, label: GEMINI_MODEL_LABELS[id] ?? id, group: "Gemini" })),
  ...Object.entries(CLAUDE_MODELS).map(([id, label]) => ({ id, label, group: "Claude" })),
];

export const FALLBACK_CHAT_MODELS = FAMOUS_CHAT_MODELS;

// Models the API can call for test documents (docgen_generate.DOCUMENT_MODELS).
export const DOCUMENT_MODELS: ChatModelOption[] = DOCUMENT_MODEL_IDS.map((id) => ({
  id,
  label: GEMINI_MODEL_LABELS[id] ?? id,
  group: "Gemini",
}));

export const DEFAULT_DOCUMENT_MODEL = DOCUMENT_MODELS[0].id;

const BY_ID = new Map([...FAMOUS_CHAT_MODELS, ...DOCUMENT_MODELS].map((item) => [item.id, item]));

export function famousModel(id: string): ChatModelOption | undefined {
  return BY_ID.get(id);
}
