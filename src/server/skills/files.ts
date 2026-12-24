import type { Deps } from "../deps";
import { HttpError } from "../errors";
import type { SkillFile, SkillRecord } from "../../shared/api/skills";
import { fileExtension, MAX_SKILL_FILE_BYTES, SKILL_FILE_EXTENSIONS, TOO_LARGE_SKILL_FILE } from "../../shared/skillFiles";
import { visibleToTester } from "./access";
import { token } from "./lifecycle";
import { deleteFigures } from "./figures";
import { forgetSkillTemplateMaps } from "../render/templateMapping";

import { metadataFor } from "./fileMetadata";
import { notTemplateNote, SPREADSHEET_NAME } from "../../lib/intake";
import { documentFilePath, safeFilename } from "./workspace";

export const ALLOWED_FILE_EXTENSIONS = new Set<string>(SKILL_FILE_EXTENSIONS);

const CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf", ".md": "text/markdown", ".json": "application/json",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".csv": "text/csv", ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
};

export const extensionOf = fileExtension;

export function contentTypeFor(name: string): string {
  return CONTENT_TYPES[extensionOf(name)] ?? "application/octet-stream";
}

// The id a document uses to name one of a skill's uploaded files. The colon
// cannot appear in a stored file name (safeFilename removes it).
export const sourceIdFor = (skillId: string, filename: string): string => `upload:${skillId}:${filename}`;

// A citation names a source id and a page, not a version of the bytes, so a
// file any document grounds on stays as it is; a revision goes under a new name.
export async function groundedOn(deps: Deps, skillId: string, filename: string): Promise<number> {
  const id = sourceIdFor(skillId, filename);
  return (await deps.documents.list()).filter((document) => document.source_ids.includes(id)).length;
}

const grounded = (count: number, verb: string) =>
  new HttpError(409, "file_grounds_documents", `${count} document(s) are grounded on this file, so it cannot be ${verb} without changing the evidence behind their citations. Upload the revised file under a new name instead.`);
const fileExists = () => new HttpError(409, "file_exists", "A file with that name already exists. Replace it, keep both, or cancel.");

export interface UploadInput {
  filename: string;
  data: Uint8Array;
  kind: string;
  stage: string;
  uploadedBy: string;
  // cancel | keep | replace
  onConflict: string;
  // Set for an assigned tester's upload: conflicts are then judged against the files that tester may see.
  testerEmail?: string;
  // The creator picked the kind themselves, so the chat's guesses from file names and wording leave it alone.
  kindChosen?: boolean;
}

// A name no file of the skill uses yet: the "keep both" suffix.
function uniqueName(files: SkillRecord["files"], storedName: string, ext: string): string {
  const stem = storedName.slice(0, storedName.length - ext.length);
  let candidate = storedName;
  for (let attempt = 0; attempt < 10; attempt++) {
    candidate = safeFilename(`${stem}-${token(2)}${ext}`);
    if (!files.some((item) => item.name.toLowerCase() === candidate.toLowerCase())) break;
  }
  return candidate;
}

// The only file a tester can be in conflict with is one they uploaded themselves. A collision with any other file
// is stored under a distinct name, because every file of a skill shares one storage path per name and a write under
// the same name would overwrite someone else's bytes. A tester who explicitly asks to replace a file they can see
// but did not upload is refused; a file they cannot see is never revealed, so that case is stored under a new name.
function testerConflict(files: SkillRecord["files"], matches: SkillFile[], name: string, ext: string, input: UploadInput, email: string): { storedName: string; replacing?: SkillFile } {
  const own = matches.find((item) => item.uploaded_by.toLowerCase() === email.toLowerCase());
  if (own) return ownConflict(files, own, name, ext, input);
  if (input.onConflict === "replace" && matches.some((item) => visibleToTester(item, email))) {
    throw new HttpError(403, "file_not_yours", "A tester can replace only a file they uploaded themselves. Keep both or cancel.");
  }
  return { storedName: uniqueName(files, name, ext) };
}

function ownConflict(files: SkillRecord["files"], existing: SkillFile, name: string, ext: string, input: UploadInput): { storedName: string; replacing?: SkillFile } {
  if (input.onConflict === "keep") return { storedName: uniqueName(files, name, ext) };
  if (input.onConflict !== "replace") throw fileExists();
  return { storedName: name, replacing: existing };
}

// Decides the stored name and the file being replaced, if any, for one upload.
function resolveConflict(files: SkillRecord["files"], name: string, ext: string, input: UploadInput): { storedName: string; replacing?: SkillFile } {
  const matches = files.filter((item) => item.name.toLowerCase() === name.toLowerCase());
  if (!matches.length) return { storedName: name };
  if (input.testerEmail) return testerConflict(files, matches, name, ext, input, input.testerEmail);
  return ownConflict(files, matches[0], name, ext, input);
}

// A spreadsheet is never the template (lib/intake.ts SPREADSHEET_NAME): given a template role, by an upload or by the
// role selector (service.ts setSkillFileKind), it is refused and told why.
export function refuseSpreadsheetTemplate(kind: string | undefined, name: string): void {
  if ((kind === "template" || kind === "test-template") && SPREADSHEET_NAME.test(name)) {
    throw new HttpError(422, "file_kind_not_allowed", notTemplateNote(name));
  }
}

export async function addFile(deps: Deps, skill: SkillRecord, input: UploadInput): Promise<SkillRecord> {
  const name = safeFilename(input.filename);
  const ext = extensionOf(name);
  if (!ALLOWED_FILE_EXTENSIONS.has(ext)) {
    throw new HttpError(415, "unsupported_file_type", `File type is not supported. Accepted types: ${[...ALLOWED_FILE_EXTENSIONS].sort().join(", ")}`);
  }
  if (input.data.byteLength > MAX_SKILL_FILE_BYTES) throw new HttpError(413, "file_too_large", TOO_LARGE_SKILL_FILE);
  refuseSpreadsheetTemplate(input.kind, name);
  const next = structuredClone(skill);
  const { storedName, replacing: existing } = resolveConflict(next.files, name, ext, input);
  if (existing) {
    const count = await groundedOn(deps, next.id, existing.name);
    if (count) throw grounded(count, "replaced");
    if (existing.name !== storedName) await deps.objects.delete(documentFilePath(next.id, existing.name));
    await deleteFigures(deps.objects, next.id, existing.id);
    forgetSkillTemplateMaps(next.id);
    next.files = next.files.filter((item) => item.id !== existing.id);
  }
  await deps.objects.writeBytes(documentFilePath(next.id, storedName), input.data, contentTypeFor(storedName));
  // What the file says about itself, never authoritative and never a reason to refuse the upload (fileMetadata.ts).
  const metadata = metadataFor(storedName, input.data);
  next.files.push({
    id: token(4), name: storedName, kind: input.kind || "reference", stage: input.stage || "creation",
    content_type: ext.slice(1), size: input.data.byteLength, uploaded_by: input.uploadedBy,
    ...(input.kindChosen ? { kind_chosen: true } : {}),
    ...(metadata ? { metadata } : {}),
  });
  return next;
}

export async function removeFile(deps: Deps, skill: SkillRecord, fileId: string): Promise<SkillRecord> {
  const match = skill.files.find((item) => item.id === fileId);
  if (!match) throw new HttpError(404, "file_not_found", "File not found.");
  const count = await groundedOn(deps, skill.id, match.name);
  if (count) throw grounded(count, "removed");
  await deps.objects.delete(documentFilePath(skill.id, match.name));
  await deleteFigures(deps.objects, skill.id, fileId);
  forgetSkillTemplateMaps(skill.id);
  const next = structuredClone(skill);
  next.files = next.files.filter((item) => item.id !== fileId);
  return next;
}
