import { allowedPages } from "../auth/rbac";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { withDocumentLock } from "../locks";
import type { User } from "../users/store";
import { readSharing, roleOn } from "./sharing";
import type { DocumentRecord } from "./store";

// Same decimal label the home feed uses: 1 reads "1.0", 0.1 stays "0.1".
function versionLabel(version: number): string {
  return Number.isInteger(version) ? version.toFixed(1) : String(version);
}

// Who may download: anyone who may open the document, its invited authors (DF-73) included.
async function visibility(deps: Deps, user: User, documentId: string, owner: string): Promise<"ok" | "forbidden" | "absent"> {
  const pages = user.persona ? allowedPages(user.persona) : [];
  if (!pages.includes("documents") && !pages.includes("document")) return "forbidden";
  if (user.persona === "document-creator" && roleOn(user, owner, await readSharing(deps, documentId)) === null) return "absent";
  return "ok";
}

/** Append a download line to the document's audit trail: who, when, and the saved version. */
export async function recordDocumentDownload(deps: Deps, user: User, documentId: string): Promise<DocumentRecord> {
  return withDocumentLock(documentId, async () => {
    const current = await deps.documents.currentOf(documentId);
    if (!current) throw new HttpError(404, "not_found", "Document not found.");
    const document = current.document;
    const access = await visibility(deps, user, documentId, document.owner);
    if (access === "forbidden") throw new HttpError(403, "forbidden", "Not allowed.");
    if (access === "absent") throw new HttpError(404, "not_found", "Document not found.");
    const now = deps.now();
    const next: DocumentRecord = {
      ...document,
      audit: [
        ...document.audit,
        {
          at: "Downloaded",
          at_iso: now.toISOString(),
          who: user.name.trim() || user.email,
          action: `Downloaded v${versionLabel(document.version)}`,
        },
      ],
    };
    await deps.documents.record(next, now, current.writtenAt);
    return next;
  });
}
