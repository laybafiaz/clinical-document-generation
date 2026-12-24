import "server-only";
import type { Deps } from "@/server/deps";
import type { User } from "@/server/users/store";
import { HttpError } from "@/server/errors";
import { boundedBytes } from "@/server/limits";
import { requireKnowledgeAccess } from "./access";
export function safeAssetPart(value: string): string {
  if (!value || /[/\\\x00%?#:]/.test(value) || value === "." || value.includes(".."))
    throw new HttpError(400, "invalid_asset", "Invalid source image address.");
  return encodeURIComponent(value);
}
export function validateImage(bytes: Uint8Array, type: string): void {
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const gif = new TextDecoder().decode(bytes.slice(0, 6));
  if (!(
    (type === "image/png" && png) ||
    (type === "image/jpeg" && jpeg) ||
    (type === "image/gif" && ["GIF87a", "GIF89a"].includes(gif))
  ))
    throw new HttpError(502, "invalid_asset", "Invalid source image bytes.");
}
async function image(deps: Deps, path: string, signal?: AbortSignal, ifNoneMatch?: string) {
  const reply = await deps.searchV2.asset(path, { signal, ifNoneMatch });
  const headers = new Headers({ "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
  const etag = reply.headers.get("etag");
  if (etag) headers.set("ETag", etag);
  if (reply.status === 304) return new Response(null, { status: 304, headers });
  if (reply.status !== 200)
    throw new HttpError(reply.status === 404 ? 404 : 502, "image_unavailable", "Source image is unavailable.");
  const bytes = await boundedBytes(reply, 8 * 1024 * 1024);
  const type = (reply.headers.get("content-type") || "").split(";")[0];
  validateImage(bytes, type);
  headers.set("Content-Type", type);
  return new Response(new Uint8Array(bytes), { headers });
}
export async function fetchPage(
  deps: Deps,
  user: User,
  docId: string,
  page: number,
  signal?: AbortSignal,
  ifNoneMatch?: string,
) {
  requireKnowledgeAccess(user);
  const id = safeAssetPart(docId);
  if (!Number.isInteger(page) || page < 1) throw new HttpError(400, "invalid_page", "Invalid page number.");
  const doc = (await deps.searchV2.call("documents", { doc_ids: [docId] }, { signal })).documents.find(
    (d) => d.doc_id === docId,
  );
  if (!doc || doc.status !== "loaded" || page > doc.page_count)
    throw new HttpError(404, "not_found", "Source page not found.");
  return image(deps, `/v2/page/${id}/${page}.png`, signal, ifNoneMatch);
}
export async function fetchFigure(
  deps: Deps,
  user: User,
  docId: string,
  name: string,
  signal?: AbortSignal,
  ifNoneMatch?: string,
) {
  requireKnowledgeAccess(user);
  const id = safeAssetPart(docId),
    file = safeAssetPart(name);
  if (!/\.(png|jpe?g|gif)$/i.test(name)) throw new HttpError(400, "invalid_asset", "Unsupported source image format.");
  const doc = (await deps.searchV2.call("documents", { doc_ids: [docId] }, { signal })).documents.find(
    (d) => d.doc_id === docId,
  );
  if (!doc || doc.status !== "loaded") throw new HttpError(404, "not_found", "Source image not found.");
  return image(deps, `/v2/figure/${id}/${file}`, signal, ifNoneMatch);
}
