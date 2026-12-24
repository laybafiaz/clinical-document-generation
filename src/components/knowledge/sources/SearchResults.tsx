"use client";
import { countLabel } from "@/lib/knowledge/labels";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useKnowledge } from "../KnowledgeProvider";
import { knowledgeClient } from "@/lib/knowledge/client";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { hitPassage } from "@/lib/knowledge/passage";
import { excerpt, highlightedTokens } from "@/lib/knowledge/search-text";
import { primeSourcePage, cancelPrefetch } from "@/lib/knowledge/prefetch";
import { sourceTitle } from "@/shared/knowledge/v2/model";
import type { Schema } from "@/shared/knowledge/v2/types";
import { SelectField, SearchField } from "@/components/ui/fields";
import { clearSourceFilters } from "@/lib/knowledge/filters";
import { buttonClass, fieldClass } from "@/components/ui/classes";
export function groupSourceHits(hits: Schema<"Hit">[]): { docId: string; hits: Schema<"Hit">[] }[] {
  const groups = new Map<string, Schema<"Hit">[]>();
  for (const hit of hits) groups.set(hit.doc_id, [...(groups.get(hit.doc_id) || []), hit]);
  return [...groups].map(([docId, hits]) => ({ docId, hits }));
}
export function SearchResults() {
  const state = useKnowledge(),
    query = useSearchParams(),
    router = useRouter();
  const q = query.get("q") || "",
    kind = query.get("kind") || "",
    mode = query.get("mode") || "hybrid",
    ids = state.scopeDocIds.join(",");
  const setResultDocIds = state.setResultDocIds,
    status = state.status;
  const key = JSON.stringify([q, kind, mode, ids]);
  const [documentFilter, setDocumentFilter] = useState("");
  const chosen =
    state.filters.docs === undefined
      ? state.documents.filter((d) => d.status === "loaded").map((d) => d.doc_id)
      : state.filters.docs.split(",").filter(Boolean);
  const [reply, setReply] = useState<{ key: string; hits: Schema<"Hit">[]; error: boolean }>({
      key: "",
      hits: [],
      error: false,
    }),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    if (status !== "ready" || !q.trim() || !ids) return;
    const abort = new AbortController();
    void knowledgeClient
      .call(
        "search",
        {
          query: q,
          doc_ids: ids.split(","),
          k: 20,
          mode: mode === "keyword" || mode === "vector" ? mode : "hybrid",
          ...(kind && ["table", "section", "figure"].includes(kind) ? { kinds: [kind as Schema<"Hit">["kind"]] } : {}),
        },
        { signal: abort.signal },
      )
      .then((value) => {
        if (!abort.signal.aborted) {
          setReply({ key, hits: value.hits, error: false });
          setResultDocIds([...new Set(value.hits.map((h) => h.doc_id))]);
          value.hits.slice(0, 3).forEach((hit) => primeSourcePage(hit.doc_id, hit.revision, hit.page_start));
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setReply({ key, hits: [], error: true });
          setResultDocIds([]);
        }
      });
    return () => {
      abort.abort();
      cancelPrefetch();
    };
  }, [key, q, ids, kind, mode, status, setResultDocIds, retry]);
  const hits = reply.key === key ? reply.hits : [];
  useEffect(() => {
    if (!ids || !q.trim()) setResultDocIds([]);
  }, [ids, q, setResultDocIds]);
  const set = (name: string, value: string) => {
    const next = new URLSearchParams(query.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    router.push(`/knowledge/sources/search?${next}`);
  };
  const card = (hit: Schema<"Hit">) => (
    <article key={hit.chunk_id} className="knowledge-hit">
      <p className="knowledge-count">
        {hit.kind === "figure" ? "Image description, not citable" : hit.kind} · {hit.section_path.join(" / ")} · pages{" "}
        {hit.page_start}–{hit.page_end}
      </p>
      <p>
        {highlightedTokens(excerpt(hit.text, q), q).map((part, i) =>
          part.match ? <mark key={i}>{part.text}</mark> : part.text,
        )}
      </p>
      <Link
        href={sourceDocumentHref(
          {
            docId: hit.doc_id,
            page: hit.page_start,
            sectionId: hit.section_id || undefined,
            chunkId: hit.chunk_id,
            tableId: hit.table_id || undefined,
            passage: hit.kind === "figure" ? undefined : hitPassage(hit),
          },
          new URLSearchParams(query.toString()),
        )}
        onMouseEnter={() =>
          primeSourcePage(hit.doc_id, hit.revision, hit.page_start, hit.kind === "figure" ? undefined : hitPassage(hit))
        }
      >
        Open page
      </Link>
      <details>
        <summary>Rank details</summary>Keyword rank: {hit.keyword_rank ?? "Not reported"}; vector rank:{" "}
        {hit.vector_rank ?? "Not reported"}
      </details>
    </article>
  );
  return (
    <div className="knowledge-page">
      <h1>Source search</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const value = new FormData(e.currentTarget).get("q");
          set("q", String(value || ""));
        }}
      >
        <input key={q} name="q" defaultValue={q} aria-label="Search passages" className={fieldClass} />
        <button className={buttonClass("primary")} type="submit">
          Search
        </button>
      </form>
      <div className="knowledge-filters">
        {(
          [
            ["collection", "Collection", "collection"],
            ["type", "Document type", "document_type"],
            ["intake", "Intake", "intake"],
          ] as const
        ).map(([name, label, field]) => (
          <label key={name}>
            {label}
            <select
              className={fieldClass}
              value={state.filters[name] || ""}
              onChange={(e) => set(name, e.target.value)}
            >
              <option value="">All</option>
              {[...new Set(state.documents.map((doc) => doc[field]).filter(Boolean))].map((value) => (
                <option key={value} value={value!}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div>
          <label>
            Documents
            <SelectField
              multiple
              size={4}
              style={{ height: "auto" }}
              aria-label="Documents"
              value={chosen}
              onChange={(event) => {
                const next = new URLSearchParams(query.toString());
                next.set("docs", Array.from(event.target.selectedOptions, (option) => option.value).join(","));
                router.push(`/knowledge/sources/search?${next}`);
              }}
            >
              {state.documents
                .filter((doc) => doc.status === "loaded")
                .map((doc) => (
                  <option
                    key={doc.doc_id}
                    value={doc.doc_id}
                    hidden={!`${sourceTitle(doc)} ${doc.doc_id}`.toLowerCase().includes(documentFilter.toLowerCase())}
                  >
                    {sourceTitle(doc)}
                  </option>
                ))}
            </SelectField>
          </label>
          <SearchField
            label="Filter documents"
            placeholder="Filter documents"
            value={documentFilter}
            onChange={setDocumentFilter}
          />
        </div>
        <label>
          Kind{" "}
          <select className={fieldClass} value={kind} onChange={(e) => set("kind", e.target.value)}>
            <option value="">All</option>
            {["section", "table", "figure"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Mode{" "}
          <select className={fieldClass} value={mode} onChange={(e) => set("mode", e.target.value)}>
            {["hybrid", "keyword", "vector"].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <button
          className={buttonClass("ghost", "sm")}
          onClick={() =>
            router.push(`/knowledge/sources/search?${clearSourceFilters(new URLSearchParams(query.toString()))}`)
          }
        >
          Clear filters
        </button>
      </div>
      {state.status === "loading" ? (
        <p role="status">Loading source scope…</p>
      ) : !ids ? (
        <p>No readable sources match this scope.</p>
      ) : !q.trim() ? (
        <p>Enter a passage query.</p>
      ) : reply.key !== key ? (
        <p role="status">Searching passages…</p>
      ) : reply.error ? (
        <p role="alert">
          Search is unavailable. <button onClick={() => setRetry((v) => v + 1)}>Try again</button>
        </p>
      ) : !hits.length ? (
        <p>No passages found.</p>
      ) : (
        groupSourceHits(hits).map((group) => (
          <section key={group.docId} className="knowledge-search-group">
            <h2
              title={
                state.documents.find((d) => d.doc_id === group.docId)
                  ? sourceTitle(state.documents.find((d) => d.doc_id === group.docId)!)
                  : group.docId
              }
            >
              {state.documents.find((d) => d.doc_id === group.docId)?.title || group.docId}
            </h2>
            {card(group.hits[0])}
            {group.hits.length > 1 && (
              <details>
                <summary>{countLabel(group.hits.length - 1, "more passage")}</summary>
                {group.hits.slice(1).map(card)}
              </details>
            )}
          </section>
        ))
      )}
    </div>
  );
}
