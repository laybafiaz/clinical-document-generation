import { handle, json } from "@/server/http";
import { detailFor, submitSkillForPublication } from "@/server/skills/service";
import { SkillPublicationRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillPublicationRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await submitSkillForPublication(deps, principal.user, params.skillId, body.document_id))),
);
