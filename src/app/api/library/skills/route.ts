import { handle, json } from "@/server/http";
import { listLibrary } from "@/server/library/catalogue";

export const GET = handle({ auth: "required" }, async ({ principal, url, deps }) =>
  json(await listLibrary(deps, principal.user, url.searchParams.get("q") ?? "")),
);
