export function figureName(reference: unknown): string | null {
  if (typeof reference !== "string") return null;
  const match = /^(?:figures\/)?([A-Za-z0-9_-]+\.(?:png|jpe?g|gif))$/i.exec(reference);
  return match?.[1] || null;
}
