"use client";
import { useEffect, useState, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { sourceSelection } from "@/lib/knowledge/navigation";
import { useKnowledge } from "../KnowledgeProvider";
import { assembleSource } from "@/lib/knowledge/sections";
import { knowledgeClient } from "@/lib/knowledge/client";
import type { SourceDetail } from "@/shared/knowledge/v2/model";
import { SourceDocumentWorkspace } from "./SourceDocumentWorkspace";
export function SourceDocument({ docId }: { docId: string }) {
  const query = useSearchParams();
  const { documents, status } = useKnowledge();
  const document = documents.find((d) => d.doc_id === docId),
    key = `${docId}:${document?.revision || ""}`;
  const currentQuery = useRef(query.toString());
  useEffect(() => {
    currentQuery.current = query.toString();
  }, [query]);
  const [first, setFirst] = useState<{ key: string; detail: SourceDetail } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; detail: SourceDetail | null; error: string }>({
      key: "",
      detail: null,
      error: "",
    }),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!document) return;
    const abort = new AbortController();
    const selected = sourceSelection(new URLSearchParams(currentQuery.current), document.page_count);
    void assembleSource(document, knowledgeClient, abort.signal, {
      initialPage: selected.page,
      onProgress: (detail) => {
        if (!abort.signal.aborted) setFirst({ key, detail });
      },
    })
      .then((detail) => {
        if (!abort.signal.aborted) setLoaded({ key, detail, error: "" });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setLoaded({ key, detail: null, error: "Source details are unavailable or incomplete." });
      });
    return () => abort.abort();
  }, [document, key, retry, docId]);
  if (status === "ready" && !document)
    return (
      <div className="knowledge-page">
        <h1>Source unavailable</h1>
        <p>This source is not in the current catalog.</p>
      </div>
    );
  if (loaded.key === key && loaded.error)
    return (
      <div className="knowledge-page" role="alert">
        {loaded.error}
        <button onClick={() => setRetry((v) => v + 1)}>Try again</button>
      </div>
    );
  if (loaded.key !== key || !loaded.detail) {
    if (first?.key === key) return <SourceDocumentWorkspace key={key} detail={first.detail} loadingDetails />;
    return (
      <div className="knowledge-page" role="status">
        Loading printed source…
      </div>
    );
  }
  return <SourceDocumentWorkspace key={key} detail={loaded.detail} loadingDetails={false} />;
}
