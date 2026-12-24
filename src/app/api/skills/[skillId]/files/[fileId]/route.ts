import { attachment, handle, inlineFile, json } from "@/server/http";
import { contentTypeFor, extensionOf } from "@/server/skills/files";
import { detailFor, downloadSkillFile, removeSkillFile, setSkillFileKind, viewerOf } from "@/server/skills/service";
import { SkillFileKindRequest } from "@/shared/api/skills";

// Only types a browser shows without running anything of the file's own.
const VIEWABLE = new Set([".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp"]);

export const GET = handle({ auth: "required" }, async ({ request, principal, params, deps }) => {
  const { name, data } = await downloadSkillFile(deps, principal.user, params.skillId, params.fileId);
  const view = new URL(request.url).searchParams.get("view") === "1";
  return view && VIEWABLE.has(extensionOf(name)) ? inlineFile(data, contentTypeFor(name), name) : attachment(data, name);
});

export const PATCH = handle({ auth: "required", body: SkillFileKindRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await setSkillFileKind(deps, principal.user, params.skillId, params.fileId, body), viewerOf(principal.user))),
);

export const DELETE = handle({ auth: "required" }, async ({ principal, params, deps }) =>
  json(await detailFor(deps, await removeSkillFile(deps, principal.user, params.skillId, params.fileId), viewerOf(principal.user))),
);
