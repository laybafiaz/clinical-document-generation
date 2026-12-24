export function searchTokens(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])];
}
export function excerpt(text: string, query: string, limit = 320): string {
  const words = searchTokens(query),
    lower = text.toLowerCase(),
    positions = words.map((w) => lower.indexOf(w)).filter((p) => p >= 0);
  const at = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, at - 80);
  return (start ? "…" : "") + text.slice(start, start + limit) + (text.length > start + limit ? "…" : "");
}
export function highlightedTokens(text: string, query: string): { text: string; match: boolean }[] {
  const tokens = searchTokens(query);
  return text
    .split(/([\p{L}\p{N}]+)/gu)
    .filter(Boolean)
    .map((part) => ({ text: part, match: tokens.includes(part.toLowerCase()) }));
}
