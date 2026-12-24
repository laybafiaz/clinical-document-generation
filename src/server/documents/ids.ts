import { randomBytes } from "node:crypto";

// A new document id: "doc-" and 12 lowercase hex characters (48 random bits), URL-safe and free of ":" (the unit
// id separator). The in-memory store resets on every cold start, so a counter cannot keep ids unique; random ids
// can. Earlier documents keep their "doc-<n>" ids, which every reader still accepts as opaque strings.
export const DOCUMENT_ID_PATTERN = /^doc-[0-9a-f]{12}$/;

export const newDocumentId = (): string => `doc-${randomBytes(6).toString("hex")}`;

// A fresh id that neither the in-memory store nor the saved rows hold; regenerates on a collision.
export async function freshDocumentId(
  taken: (id: string) => boolean | Promise<boolean>,
  generate: () => string = newDocumentId,
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = generate();
    if (!(await taken(id))) return id;
  }
  throw new Error("Could not allocate an unused document id.");
}
