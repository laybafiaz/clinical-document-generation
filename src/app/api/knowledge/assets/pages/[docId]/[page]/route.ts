import { handle } from "@/server/http";
import { fetchPage } from "@/server/knowledge/v2/assets";
export const GET = handle({ auth: "required" }, async ({ deps, principal, params, request }) =>
  fetchPage(
    deps,
    principal.user,
    params.docId,
    Number(params.page),
    request.signal,
    request.headers.get("if-none-match") ?? undefined,
  ),
);
