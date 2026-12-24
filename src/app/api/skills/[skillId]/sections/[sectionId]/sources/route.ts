import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";
import { requireOwner } from "@/server/skills/access";
import { sectionSources } from "@/server/skills/sectionSources";
import { loadSkill, viewerOf } from "@/server/skills/service";

// `occurrence` picks among sections that share an id (0 is the first); absent, a shared id is refused. Present, it is one
// non-negative whole number: any other value is refused, never read as absent. One past the last match is a 404 later.
function occurrenceOf(values: string[]): number | undefined {
  if (!values.length) return undefined;
  if (values.length > 1 || !/^\d+$/.test(values[0])) {
    throw new HttpError(400, "bad_request", "occurrence must be one whole number, 0 or more.");
  }
  return Number(values[0]);
}

// One section's declared sources and source_mapping, and which of the skill's input uploads each matches today. The
// owner's: a tester or any other viewer is refused as for any change to the skill (not_owner).
export const GET = handle({ auth: "required" }, async ({ request, principal, params, deps }) => {
  const skill = await loadSkill(deps, params.skillId);
  requireOwner(skill, viewerOf(principal.user));
  const occurrence = occurrenceOf(new URL(request.url).searchParams.getAll("occurrence"));
  return json(sectionSources(skill, params.sectionId, occurrence));
});
