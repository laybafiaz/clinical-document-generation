import { fileExtension, MAX_SKILL_FILE_BYTES, SKILL_FILE_EXTENSIONS, TOO_LARGE_SKILL_FILE } from "@/shared/skillFiles";

// What each upload button offers. A test result can also be a CSV or an .xls spreadsheet; the chat's attach also takes
// video. Every button takes an Excel workbook (.xlsx), which a test run reads through the document agents a sheet to a
// page (server/skills/extract.ts). In the Builder's chat a workbook is named by its file, as a PDF's text is, until a
// run has read it; it is never proposed as the template (lib/intake.ts SPREADSHEET_NAME).
export const TEST_RESULT_EXTENSIONS: readonly string[] = SKILL_FILE_EXTENSIONS;
export const ATTACH_EXTENSIONS: readonly string[] = SKILL_FILE_EXTENSIONS.filter((ext) => ![".csv", ".xls"].includes(ext));
export const DOCUMENT_EXTENSIONS: readonly string[] = ATTACH_EXTENSIONS.filter((ext) => ![".mp4", ".mov", ".webm"].includes(ext));

const TYPE_LABEL: Record<string, string> = {
  ".pdf": "PDF", ".docx": "Word", ".pptx": "PowerPoint", ".md": "Markdown", ".json": "JSON",
  ".csv": "CSV", ".xls": "Excel", ".xlsx": "Excel",
  ".png": "PNG", ".jpg": "JPG", ".jpeg": "JPG", ".gif": "GIF", ".webp": "WebP",
  ".mp4": "MP4", ".mov": "MOV", ".webm": "WebM",
};

export const acceptFor = (extensions: readonly string[]): string => extensions.join(",");

export function supportedTypes(extensions: readonly string[]): string {
  const labels = [...new Set(extensions.map((ext) => TYPE_LABEL[ext] ?? ext))];
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : (labels[0] ?? "");
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why the server would refuse this file, or null when it can be sent. */
export function skillUploadProblem(file: { name: string; size: number }, extensions: readonly string[]): string | null {
  if (!extensions.includes(fileExtension(file.name))) {
    return `${file.name} can't be uploaded. Supported types are ${supportedTypes(extensions)}.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_SKILL_FILE_BYTES) return `${file.name} is ${megabytes(file.size)}. ${TOO_LARGE_SKILL_FILE}`;
  return null;
}

export type NameClashChoice = "replace" | "keep" | "cancel";

/**
 * Sends a file, and when the skill already has a file of that name (file_exists), asks what to do: replace it, keep
 * both (the new file gets a new name), or cancel. Null when cancelled; nothing is overwritten unless the answer is
 * replace.
 */
export async function uploadResolvingNameClash<T>(
  send: (onConflict: NameClashChoice) => Promise<T>,
  name: string,
  ask: (name: string) => Promise<NameClashChoice>,
): Promise<T | null> {
  try {
    return await send("cancel");
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "file_exists") throw err;
    const choice = await ask(name);
    return choice === "cancel" ? null : send(choice);
  }
}

/** Splits picked files into those to send and a warning for each one held back. */
export function screenSkillUploads<T extends { name: string; size: number }>(
  files: readonly T[],
  extensions: readonly string[],
): { accepted: T[]; warnings: string[] } {
  const accepted: T[] = [];
  const warnings: string[] = [];
  for (const file of files) {
    const problem = skillUploadProblem(file, extensions);
    if (problem) warnings.push(problem);
    else accepted.push(file);
  }
  return { accepted, warnings };
}
