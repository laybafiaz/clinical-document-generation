import { sourcePageUrl, knowledgeClient } from "./client";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
let epoch = "";
const proof = new Map<string, { value: ToolResponse<"page">; expires: number }>();
const pages = new Map<string, { index: ToolResponse<"read">; image: string; bytes: number; expires: number }>();
const queued = new Map<string, AbortController>();
const MAX_BYTES = 8 * 1024 * 1024;
const keyOf = (docId: string, revision: string | null, page: number) => JSON.stringify([epoch, docId, revision, page]);
function remove(key: string) {
  const item = pages.get(key);
  if (item) URL.revokeObjectURL(item.image);
  pages.delete(key);
}
function prune() {
  for (const [key, item] of pages) if (item.expires <= Date.now()) remove(key);
}
export function resetKnowledgeCaches(owner: string) {
  if (owner === epoch) return;
  epoch = owner;
  cancelPrefetch();
  for (const key of pages.keys()) remove(key);
  proof.clear();
  if (typeof document !== "undefined")
    document.querySelectorAll("[data-source-preload]").forEach((link) => link.remove());
}
export function cachedSourceIndex(docId: string, revision: string | null, page: number) {
  prune();
  return pages.get(keyOf(docId, revision, page))?.index ?? null;
}
export function cachedSourceImage(docId: string, revision: string | null, page: number) {
  prune();
  return pages.get(keyOf(docId, revision, page))?.image ?? null;
}
export function primeSourcePage(docId: string, revision: string | null, page: number, passage?: string) {
  if (typeof document === "undefined") return;
  const href = sourcePageUrl(docId, page),
    key = keyOf(docId, revision, page),
    proofKey = JSON.stringify([epoch, docId, revision, page, passage]);
  if (
    !Array.from(document.querySelectorAll<HTMLLinkElement>("[data-source-preload]")).some(
      (l) => l.getAttribute("href") === href,
    )
  ) {
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.href = href;
    link.dataset.sourcePreload = "true";
    link.onload = link.onerror = () => link.remove();
    document.head.append(link);
    const links = document.querySelectorAll("[data-source-preload]");
    if (links.length > 8) links[0].remove();
  }
  prune();
  if (
    queued.size >= 4 ||
    queued.has(key) ||
    (pages.has(key) && (!passage || (proof.get(proofKey)?.expires ?? 0) > Date.now()))
  )
    return;
  const abort = new AbortController();
  queued.set(key, abort);
  void (async () => {
    if (!pages.has(key)) {
      const response = await fetch(href, {
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        signal: abort.signal,
      });
      if (
        !response.ok ||
        !["image/png", "image/jpeg", "image/gif"].includes(response.headers.get("content-type") ?? "")
      )
        return;
      const image = await response.blob();
      if (image.size > MAX_BYTES) return;
      const index = await knowledgeClient.call(
        "read",
        { doc_id: docId, pages: [page, page] },
        { signal: abort.signal },
      );
      const bytes = image.size + new TextEncoder().encode(JSON.stringify(index)).byteLength;
      if (abort.signal.aborted || bytes > MAX_BYTES || index.doc_id !== docId) return;
      while (pages.size >= 32 || [...pages.values()].reduce((sum, p) => sum + p.bytes, 0) + bytes > MAX_BYTES)
        remove(pages.keys().next().value!);
      pages.set(key, { index, image: URL.createObjectURL(image), bytes, expires: Date.now() + 180000 });
    }
    if (passage) {
      const value = await knowledgeClient.call("page", { doc_id: docId, page, passage }, { signal: abort.signal });
      if (!abort.signal.aborted) {
        while (proof.size >= 16) proof.delete(proof.keys().next().value!);
        proof.set(proofKey, { value, expires: Date.now() + 30000 });
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      if (queued.get(key) === abort) queued.delete(key);
    });
}
export function cachedProof(docId: string, revision: string | null, page: number, passage: string) {
  const key = JSON.stringify([epoch, docId, revision, page, passage]),
    entry = proof.get(key);
  if (entry && entry.expires > Date.now()) return entry.value;
  proof.delete(key);
  return null;
}
export function cancelPrefetch() {
  for (const abort of queued.values()) abort.abort();
  queued.clear();
}
