import { handle } from "@/server/http";
import { fetchFigure } from "@/server/knowledge/v2/assets";
export const GET = handle({ auth: "required" }, async ({ deps, principal, params, request }) =>
  fetchFigure(
    deps,
    principal.user,
    params.docId,
    params.name,
    request.signal,
    request.headers.get("if-none-match") ?? undefined,
  ),
);
