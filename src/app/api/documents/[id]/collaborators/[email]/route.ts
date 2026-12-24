import { handle, json } from "@/server/http";
import { boundedText } from "@/server/limits";
import { removeAuthor } from "@/server/documents/sharing";

export const runtime = "nodejs";

// The invited author to remove: {email} in the body when one is sent, else the path segment. Next hands the
// segment over decoded, so it is decoded again only when it still reads encoded (an email always holds "@"):
// an address with "%" in it is never decoded twice.
function segmentEmail(segment: string): string {
  if (segment.includes("@")) return segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const MAX_BODY_BYTES = 4096;

async function bodyEmail(request: Request): Promise<string | undefined> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(await boundedText(request, MAX_BODY_BYTES));
  } catch {
    return undefined;
  }
  const email = body && typeof body === "object" ? (body as { email?: unknown }).email : undefined;
  return typeof email === "string" && email.trim() ? email : undefined;
}

export const DELETE = handle({ auth: "required" }, async ({ request, principal, params, deps }) =>
  json(await removeAuthor(deps, principal.user, params.id, (await bodyEmail(request)) ?? segmentEmail(params.email))),
);
