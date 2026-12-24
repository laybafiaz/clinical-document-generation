import { handle, json } from "@/server/http";
import { createSkill, detailFor, listSkills } from "@/server/skills/service";
import { SkillCreateRequest } from "@/shared/api/skills";

export const GET = handle({ auth: "required" }, async ({ principal, url, deps }) => json(await listSkills(deps, principal.user, url.searchParams.get("q"))));

export const POST = handle({ auth: "required", body: SkillCreateRequest }, async ({ principal, body, deps }) =>
  json(await detailFor(deps, await createSkill(deps, principal.user, body)), { status: 201 }),
);
