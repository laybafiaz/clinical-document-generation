import type { Schema } from "@/shared/knowledge/v2/types";
export function hitPassage(hit: Pick<Schema<"Hit">, "text">): string {
  const lines = hit.text.trim().split("\n");
  if (lines.length > 1 && /^\d+(?:\.\d+)*\.?\s+\D/.test(lines[0])) lines.shift();
  return lines.join(" ").replace(/\|/g, " ").split(/\s+/).filter(Boolean).slice(0, 30).join(" ");
}
