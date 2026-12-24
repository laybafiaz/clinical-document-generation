import { handle, inlineFile } from "@/server/http";
import { HttpError } from "@/server/errors";
import { roleOn, visibleToTester } from "@/server/skills/access";
import { figureBytes } from "@/server/skills/figures";
import { loadSkill, viewerOf } from "@/server/skills/service";

// A figure copied from a source file into a test document, to the same people as that file (downloadSkillFile): the
// owner and a reviewing business administrator, and an assigned tester for their own test material only.
export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  const skill = await loadSkill(deps, params.skillId);
  const role = roleOn(skill, viewerOf(principal.user));
  if (role !== "owner" && role !== "tester" && role !== "reviewer") throw new HttpError(403, "file_not_visible", "Not allowed to view this file.");
  const missing = new HttpError(404, "figure_not_found", "Figure not found.");
  const file = skill.files.find((item) => item.id === params.fileId);
  if (!file || (role === "tester" && !visibleToTester(file, principal.user.email)) || !/^\d{1,3}$/.test(params.index)) throw missing;
  const figure = await figureBytes(deps.objects, skill.id, file, Number(params.index));
  if (!figure) throw missing;
  return inlineFile(figure.data, figure.mime);
});
