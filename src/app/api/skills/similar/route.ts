import { handle, json } from "@/server/http";
import { similarSkills } from "@/server/skills/service";

export const GET = handle({ auth: "required", permission: "skill.create" }, async ({ url, deps }) =>
  json(await similarSkills(deps, url.searchParams.get("name") ?? "", url.searchParams.get("description") ?? "")),
);
