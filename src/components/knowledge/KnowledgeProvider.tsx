"use client";
import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { knowledgeClient } from "@/lib/knowledge/client";
import { sourceFilters, resolveSourceScope, type SourceFilters } from "@/lib/knowledge/filters";
import type { SourceDocument } from "@/shared/knowledge/v2/model";
import { tools, type ToolResponse } from "@/shared/knowledge/v2/types";
import { SourceConversationProvider } from "./SourceAskPanel";
import { resetKnowledgeCaches } from "@/lib/knowledge/prefetch";
export type KnowledgeState = {
  documents: SourceDocument[];
  status: "loading" | "ready" | "error";
  error: string;
  filters: SourceFilters;
  scopeDocIds: string[];
  selectionIsEmpty: boolean;
  resultDocIds: string[] | null;
  setResultDocIds: (ids: string[] | null) => void;
  reviews: ToolResponse<"reviews"> | null;
  historyError: boolean;
  refreshReviews: () => Promise<void>;
  reload: () => void;
};
const Context = createContext<KnowledgeState | null>(null);
export function KnowledgeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const path = usePathname(),
    query = useSearchParams();
  const [catalog, setCatalog] = useState<{
    owner: string;
    documents: SourceDocument[];
    status: "loading" | "ready" | "error";
    error: string;
  }>({ owner: "", documents: [], status: "loading", error: "" });
  const [reviewSnapshot, setReviewSnapshot] = useState<{ owner: string; reply: ToolResponse<"reviews"> } | null>(null),
    [historyError, setHistoryError] = useState(false),
    [revision, setRevision] = useState(0),
    [resultSnapshot, setResultSnapshot] = useState<{ key: string; ids: string[] | null }>({ key: "", ids: null });
  const owner = user?.email || "",
    active = path.startsWith("/knowledge/sources") || path.startsWith("/knowledge/quality/review");
  const resultKey = JSON.stringify([owner, path, query.toString()]);
  const resultDocIds = resultSnapshot.key === resultKey ? resultSnapshot.ids : null;
  const setResultDocIds = useCallback(
    (ids: string[] | null) => setResultSnapshot({ key: resultKey, ids }),
    [resultKey],
  );
  const reviews = reviewSnapshot?.owner === owner ? reviewSnapshot.reply : null;
  const setReviews = useCallback(
    (reply: ToolResponse<"reviews"> | null) => setReviewSnapshot(reply ? { owner, reply } : null),
    [owner],
  );
  const documents = catalog.owner === owner ? catalog.documents : [];
  useEffect(() => {
    resetKnowledgeCaches(owner);
    return () => resetKnowledgeCaches("");
  }, [owner]);
  useEffect(() => {
    if (!owner || !active) return;
    const abort = new AbortController();
    Promise.all([
      knowledgeClient.call("version", {}, { signal: abort.signal }),
      knowledgeClient.call("documents", {}, { signal: abort.signal }),
    ])
      .then(([version, reply]) => {
        if (!tools.every((t) => version.tools.includes(t))) throw new Error("Search service is incompatible.");
        if (!abort.signal.aborted) setCatalog({ owner, documents: reply.documents, status: "ready", error: "" });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setCatalog({ owner, documents: [], status: "error", error: "Source service is unavailable. Try again." });
      });
    return () => abort.abort();
  }, [owner, active, revision]);
  const filters = sourceFilters(new URLSearchParams(query.toString()));
  const reviewFilterKey = JSON.stringify([
    filters.collection,
    filters.type,
    filters.intake,
    filters.find,
    filters.review,
    filters.docs,
    query.get("unreviewed"),
  ]);
  useEffect(() => {
    if (!owner || !active) return;
    const abort = new AbortController();
    // Delay dispatch until effect replay has cleaned up the abandoned subscription.
    queueMicrotask(() => {
      if (abort.signal.aborted) return;
      knowledgeClient
        .call("reviews", {}, { signal: abort.signal })
        .then((value) => {
          if (!abort.signal.aborted) {
            setReviews(value);
            setHistoryError(false);
          }
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            setReviews(null);
            setHistoryError(true);
          }
        });
    });
    return () => abort.abort();
  }, [owner, active, revision, reviewFilterKey, setReviews]);
  const scope = resolveSourceScope(documents, filters, reviews?.feedback);
  const segment =
    path.startsWith("/knowledge/sources/") && !path.endsWith("/search")
      ? decodeURIComponent(path.split("/")[3] || "")
      : null;
  const ids = segment
    ? documents.filter((d) => d.doc_id === segment && d.status === "loaded").map((d) => d.doc_id)
    : scope.docIds;
  const state: KnowledgeState = {
    documents,
    status: catalog.owner === owner ? catalog.status : "loading",
    error: catalog.error,
    filters,
    scopeDocIds: ids,
    selectionIsEmpty: ids.length === 0,
    resultDocIds,
    setResultDocIds,
    reviews,
    historyError,
    refreshReviews: async () => {
      try {
        setReviews(await knowledgeClient.call("reviews", {}));
        setHistoryError(false);
      } catch {
        setHistoryError(true);
        throw new Error("Review history is unavailable.");
      }
    },
    reload: () => setRevision((v) => v + 1),
  };
  return (
    <Context.Provider value={state}>
      <SourceConversationProvider key={owner}>{children}</SourceConversationProvider>
    </Context.Provider>
  );
}
export function useKnowledge() {
  const state = useContext(Context);
  if (!state) throw new Error("Sources require the knowledge provider.");
  return state;
}
