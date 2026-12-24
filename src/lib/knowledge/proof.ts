import { knowledgeClient } from "./client";
import type { SourcePage } from "@/shared/knowledge/v2/model";
export function boxPercent(b: { x0: number; y0: number; x1: number; y1: number }, width: number, height: number) {
  return {
    left: (100 * b.x0) / width,
    top: (100 * b.y0) / height,
    width: (100 * (b.x1 - b.x0)) / width,
    height: (100 * (b.y1 - b.y0)) / height,
  };
}
export function validGeometry(reply: SourcePage): boolean {
  return (
    Number.isFinite(reply.width_pt) &&
    Number.isFinite(reply.height_pt) &&
    reply.width_pt > 0 &&
    reply.height_pt > 0 &&
    reply.boxes.every(
      ([x0, y0, x1, y1]) =>
        [x0, y0, x1, y1].every(Number.isFinite) &&
        x0 >= 0 &&
        y0 >= 0 &&
        x1 > x0 &&
        y1 > y0 &&
        x1 <= reply.width_pt &&
        y1 <= reply.height_pt,
    )
  );
}
export async function bestProof(
  docId: string,
  pages: number[],
  passage: string,
  signal: AbortSignal,
): Promise<SourcePage | null> {
  let best: SourcePage | null = null;
  const unique = [...new Set(pages)].sort((a, b) => a - b);
  for (let i = 0; i < unique.length; i += 4) {
    const replies = await Promise.all(
      unique.slice(i, i + 4).map((page) => knowledgeClient.call("page", { doc_id: docId, page, passage }, { signal })),
    );
    if (signal.aborted) return null;
    for (const reply of replies)
      if (
        reply.doc_id === docId &&
        unique.includes(reply.page) &&
        validGeometry(reply) &&
        (!best || reply.matched > best.matched)
      )
        best = reply;
  }
  return best;
}
