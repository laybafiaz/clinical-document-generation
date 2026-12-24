export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
export function reviewReason(code: string | null): string {
  if (!code) return "Reason not reported";
  if (code === "text_layer_unreadable") return "Unreadable text layer";
  const readable = code.replaceAll("_", " ");
  return readable[0].toUpperCase() + readable.slice(1);
}
