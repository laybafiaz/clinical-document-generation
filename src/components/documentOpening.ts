// What the document page shows before its document is open. Pure, so tests read the same rules.

export type DocumentOpening = { state: "loading" } | { state: "failed"; message: string };

export const NO_DOCUMENT_NAMED = "The link does not name a document.";

// Still loading while a named document has not answered; failed once it could not be read, or when none is named.
export function documentOpening(docId: string | undefined, error: string | null): DocumentOpening {
  if (!docId) return { state: "failed", message: NO_DOCUMENT_NAMED };
  if (error) return { state: "failed", message: error };
  return { state: "loading" };
}
