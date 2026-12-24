"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { backend, type BackendDocumentSummary } from "@/lib/client/backend";
import { FavoriteStar, useFavorites } from "@/components/Favorites";
import { LIST_PAGE, PagedBlock } from "@/components/PagedList";
import { useAuth } from "@/contexts/AuthContext";
import { PAGE_COLUMN } from "@/lib/layout";
import { normalizeEmail } from "@/shared/email";

export function DocumentsDashboard() {
  const { can, user } = useAuth();
  const canCreate = can("docgen.create");
  // A Document Author also sees the documents other authors invited them to.
  const invitedTo = (owner?: string) =>
    canCreate && Boolean(owner && user) && normalizeEmail(owner) !== normalizeEmail(user?.email);
  const [docs, setDocs] = useState<BackendDocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const favorites = useFavorites();

  useEffect(() => {
    let alive = true;
    backend
      .listDocuments()
      .then((rows) => {
        if (alive) setDocs(rows);
      })
      .catch((err) => {
        if (alive) {
          setError(err instanceof Error ? err.message : String(err));
          setDocs([]);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9]">
        <div className={PAGE_COLUMN}>
          <p className="eyebrow mb-1.5">DocGen</p>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="title-mark mb-2 text-[28px] font-bold tracking-[-0.03em]">
                Documents
              </h1>
              <p className="max-w-[480px] text-[13.5px] leading-[1.55] text-muted">
                Your documents. Open one to generate, read or download it.
              </p>
            </div>
            {canCreate && (
              <Link href="/docgen/new" className="btn btn-primary">
                Create New Document
              </Link>
            )}
          </div>

          {error && (
            <p className="mb-4 text-[12.5px] text-status-author" role="alert">
              {error}
            </p>
          )}

          {docs === null ? (
            <div className="space-y-2">
              <div className="skeleton h-16 w-full" />
              <div className="skeleton h-16 w-full" />
            </div>
          ) : docs.length === 0 ? (
            <div className="surface-card p-10 text-center">
              <p className="font-semibold text-[17px]">No documents yet.</p>
            </div>
          ) : (
            <PagedBlock rows={docs} pageSize={LIST_PAGE} barClassName="mt-3">
              {(page) => (
                <ul className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline bg-surface">
                  {page.map((doc) => (
                    <li key={doc.id} className="flex items-center pr-3 transition-colors hover:bg-chrome">
                      <Link
                        href={`/docgen/${encodeURIComponent(doc.id)}`}
                        className="flex min-w-0 flex-1 items-center gap-4 py-4 pl-5 pr-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[15.5px] font-semibold tracking-[-0.01em]">
                            {doc.title}
                          </p>
                          <p className="mt-[3px] font-mono text-[11px] text-muted">
                            {doc.meta}
                          </p>
                        </div>
                        {invitedTo(doc.owner) && (
                          <span className="shrink-0 rounded-full border border-hairline px-2 py-0.5 font-mono text-[10px] uppercase text-muted">
                            Invited
                          </span>
                        )}
                        <span className="shrink-0 rounded-full bg-[#f3eeff] px-2 py-0.5 font-mono text-[10px] uppercase text-[#6b38fb]">
                          {doc.status}
                        </span>
                      </Link>
                      <FavoriteStar
                        on={favorites.has("doc", doc.id)}
                        name={doc.title}
                        busy={favorites.busy}
                        onToggle={() => void favorites.toggle("doc", doc.id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </div>
      </main>
    </div>
  );
}
