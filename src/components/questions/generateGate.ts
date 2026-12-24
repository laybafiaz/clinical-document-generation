// What the workspace header's Generate button does. It is disabled while the questions are asked (the panel's own
// buttons generate then) and while a stream or a create is under way. Before anything has been generated it goes
// through the same before-first-generation gate as creating a document, so it never skips the questions; after
// that it generates again.
export type HeaderGenerate = "disabled" | "askFirst" | "regenerate";

export function headerGenerate({ phase, busy, generated }: { phase: string; busy: boolean; generated: boolean }): HeaderGenerate {
  if (busy || phase === "questions") return "disabled";
  return generated ? "regenerate" : "askFirst";
}
