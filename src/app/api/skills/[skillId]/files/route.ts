import { handle, json, readForm } from "@/server/http";
import { detailFor, uploadSkillFile, viewerOf } from "@/server/skills/service";
import { MAX_SKILL_FILE_BYTES } from "@/shared/skillFiles";

// The form around the file adds a little, so a file at the limit reaches the per-file check and its message.
const MAX_FORM_BYTES = MAX_SKILL_FILE_BYTES + 1024 * 1024;

// multipart/form-data: file, kind, stage, on_conflict
export const POST = handle({ auth: "required" }, async ({ request, principal, params, deps }) => {
  const form = await readForm(request, MAX_FORM_BYTES);
  return json(await detailFor(deps, await uploadSkillFile(deps, principal.user, params.skillId, form), viewerOf(principal.user)));
});
