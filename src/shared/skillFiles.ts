// The files a skill takes. The server refuses anything else; the upload buttons check the same list and limit
// before sending, so a wrong file is refused at once with a warning.
export const SKILL_FILE_EXTENSIONS = [
  ".pdf", ".md", ".json", ".docx", ".pptx", ".csv", ".xls", ".xlsx",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".mov", ".webm",
] as const;

export const MAX_SKILL_FILE_BYTES = 25 * 1024 * 1024;

export const TOO_LARGE_SKILL_FILE = `A file can be at most ${MAX_SKILL_FILE_BYTES / (1024 * 1024)} MB.`;

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

// The role a skill file can be given, and the stage each role belongs to. The creator's four roles are the ones the
// Skill Builder's selectors offer (lib/skillOptimize.ts builds KIND_OPTIONS from this); the tester's are their own documents, stored
// at stage "testing" (TESTER_INPUT_KINDS and "test-result").
export const OWNER_FILE_KINDS = { reference: "creation", template: "creation", training: "training", validation: "validation" } as const;
export const TESTER_FILE_KINDS = ["test-input", "test-template", "test-training", "test-validation", "test-result"] as const;
export const FILE_KINDS = [...(Object.keys(OWNER_FILE_KINDS) as (keyof typeof OWNER_FILE_KINDS)[]), ...TESTER_FILE_KINDS] as const;
