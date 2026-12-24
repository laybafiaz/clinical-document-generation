"use client";
import { countLabel } from "@/lib/knowledge/labels";
import Link from "next/link";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { namePage } from "@/lib/pageName";
import { sourceSelection, sourceDocumentHref } from "@/lib/knowledge/navigation";
import { knowledgeClient } from "@/lib/knowledge/client";
import { hitPassage } from "@/lib/knowledge/passage";
import { sourceTitle, type SourceDetail } from "@/shared/knowledge/v2/model";
import type { Schema } from "@/shared/knowledge/v2/types";
import { buttonClass, fieldClass } from "@/components/ui/classes";
import { Popover } from "@/components/ui/Popover";
import { SectionTree } from "./SectionTree";
import { RenderedSection, type PassageSelection } from "./RenderedSection";
import { TablesList } from "./TablesList";
import { PageCanvas } from "./PageCanvas";
import { PagePager } from "./PagePager";
import { ViewerSplit } from "./ViewerSplit";
import { bestProof } from "@/lib/knowledge/proof";
import { ChunkList } from "./ChunkList";
function DocumentFind({ detail }: { detail: SourceDetail }) {
  const query = useSearchParams(),
    router = useRouter(),
    anchor = useRef<HTMLFormElement>(null);
  const [draftState, setDraftState] = useState<{ query: string; text: string }>({
      query: query.get("findQuery") || "",
      text: query.get("findQuery") || "",
    }),
    [open, setOpen] = useState(false),
    [hits, setHits] = useState<Schema<"Hit">[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const mode = query.get("findMode") || "hybrid",
    kind = query.get("findKind") || "";
  const setFind = (name: string, value: string) => {
    const next = new URLSearchParams(query.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    request.current?.abort();
    setOpen(false);
    router.replace(`?${next}`);
  };
  const restored = query.get("findQuery") || "",
    draft = draftState.query === restored ? draftState.text : restored;
  const setDraft = (text: string) => setDraftState({ query: restored, text });
  useEffect(() => () => request.current?.abort(), [detail.document.doc_id]);
  async function search() {
    if (!draft.trim()) return;
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setError("");
    setOpen(true);
    const next = new URLSearchParams(query.toString());
    next.set("findQuery", draft);
    router.replace(`?${next}`);
    try {
      const value = await knowledgeClient.call(
        "search",
        {
          query: draft,
          doc_ids: [detail.document.doc_id],
          k: 20,
          mode: mode === "keyword" || mode === "vector" ? mode : "hybrid",
          ...(kind && ["section", "table", "figure"].includes(kind) ? { kinds: [kind as Schema<"Hit">["kind"]] } : {}),
        },
        { signal: abort.signal },
      );
      if (!abort.signal.aborted) setHits(value.hits);
    } catch {
      if (!abort.signal.aborted) setError("Find is unavailable.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  return (
    <form
      ref={anchor}
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void search();
      }}
    >
      <input
        className={fieldClass}
        aria-label="Find in this document"
        placeholder="Find in this document"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <select
        className={fieldClass}
        aria-label="Document find mode"
        value={mode}
        onChange={(e) => setFind("findMode", e.target.value)}
      >
        {["hybrid", "keyword", "vector"].map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
      <select
        className={fieldClass}
        aria-label="Document find kind"
        value={kind}
        onChange={(e) => setFind("findKind", e.target.value)}
      >
        <option value="">All kinds</option>
        {["section", "table", "figure"].map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
      <button className={buttonClass("secondary")} disabled={detail.document.status !== "loaded"} type="submit">
        Find
      </button>
      <Popover open={open} anchorRef={anchor} title="Find passages" onClose={() => setOpen(false)}>
        {busy ? (
          <p role="status">Finding passages…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : hits.length ? (
          hits.map((hit) => (
            <p key={hit.chunk_id}>
              <Link
                onClick={() => setOpen(false)}
                href={sourceDocumentHref(
                  {
                    docId: hit.doc_id,
                    page: hit.page_start,
                    chunkId: hit.chunk_id,
                    sectionId: hit.section_id || undefined,
                    passage: hit.kind === "figure" ? undefined : hitPassage(hit),
                  },
                  new URLSearchParams(query.toString()),
                )}
              >
                {hit.text.slice(0, 160)} · page {hit.page_start}
              </Link>
            </p>
          ))
        ) : (
          <p>No passages found.</p>
        )}
      </Popover>
    </form>
  );
}
export function SourceDocumentWorkspace({
  detail,
  loadingDetails,
  pageOutlet,
  onPassage,
}: {
  detail: SourceDetail;
  loadingDetails: boolean;
  pageOutlet?: ReactNode;
  onPassage?: (selection: PassageSelection) => void;
}) {
  const query = useSearchParams(),
    router = useRouter(),
    path = usePathname(),
    q = new URLSearchParams(query.toString()),
    selection = sourceSelection(q, detail.document.page_count);
  const selectedChunk = detail.chunks.find(
    (c) => c.chunk_id === selection.chunk || (c.table_id === selection.table && selection.table !== null),
  );
  const section =
    detail.sections.find((s) => s.section_id === (selection.section || selectedChunk?.section_id)) ||
    detail.sections.find((s) => selection.page >= s.page_start && selection.page <= s.page_end) ||
    detail.sections[0];
  useEffect(() => namePage(path, sourceTitle(detail.document)), [path, detail.document]);
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(query.toString());
    next.set(key, value);
    router.push(`${path}?${next}`);
  };
  const passageController = useRef<AbortController | null>(null);
  useEffect(() => () => passageController.current?.abort(), [path, query]);
  const [proofBusy, setProofBusy] = useState(false);
  const select = async (input: PassageSelection) => {
    if (onPassage) {
      onPassage(input);
      return;
    }
    passageController.current?.abort();
    const abort = new AbortController();
    passageController.current = abort;
    setProofBusy(true);
    try {
      const proof = await bestProof(input.docId, input.candidatePages, input.passage, abort.signal);
      if (!abort.signal.aborted)
        router.push(
          sourceDocumentHref(
            {
              docId: input.docId,
              page: proof?.page || input.candidatePages[0],
              sectionId: section?.section_id,
              passage: input.passage,
            },
            q,
          ),
        );
    } catch {
      if (!abort.signal.aborted) setProofBusy(false);
    } finally {
      if (!abort.signal.aborted) setProofBusy(false);
    }
  };
  const flags = new Set<number>(),
    figures = new Set<number>();
  for (const chunk of detail.chunks)
    if (chunk.kind === "figure" || (chunk.kind === "table" && chunk.check_status === "flagged"))
      for (let n = chunk.page_start; n <= chunk.page_end; n++) (chunk.kind === "figure" ? figures : flags).add(n);
  const onPage = (page: number) =>
    router.push(sourceDocumentHref({ docId: detail.document.doc_id, page, sectionId: section?.section_id }, q));
  if (detail.document.status === "parked")
    return (
      <div className="knowledge-page">
        <h1>{sourceTitle(detail.document)}</h1>
        <p>
          This source is parked. {countLabel(detail.document.page_count, "scanned page")}; no readable sections or
          search are available.
        </p>
      </div>
    );
  const content = (
    <div className="knowledge-reader-scroll">
      <div role="tablist" aria-label="Source views">
        {["sections", "tables", "chunks"].map((view) => (
          <button
            key={view}
            role="tab"
            id={`tab-${view}`}
            aria-controls="source-panel"
            aria-selected={selection.view === view}
            className={buttonClass(selection.view === view ? "primary" : "ghost", "sm")}
            onClick={() => update("view", view)}
          >
            {view[0].toUpperCase() + view.slice(1)}
          </button>
        ))}
      </div>
      <div id="source-panel" role="tabpanel" aria-labelledby={`tab-${selection.view}`}>
        {selection.view === "tables" ? (
          <TablesList key={detail.document.doc_id} chunks={detail.chunks} query={q} onSelect={select} />
        ) : selection.view === "chunks" ? (
          <ChunkList key={detail.document.doc_id} chunks={detail.chunks} />
        ) : section ? (
          <>
            <h2>{section.title || section.path.join(" / ")}</h2>
            <div role="tablist" aria-label="Section views">
              {["rendered", "text", "chunks"].map((view) => (
                <button
                  key={view}
                  role="tab"
                  aria-selected={selection.subview === view}
                  onClick={() => update("subview", view)}
                  className={buttonClass("ghost", "sm")}
                >
                  {view}
                </button>
              ))}
            </div>
            {selection.subview === "text" ? (
              <pre>{section.text}</pre>
            ) : selection.subview === "chunks" ? (
              <ChunkList chunks={detail.chunks.filter((c) => c.section_id === section.section_id)} />
            ) : (
              <RenderedSection section={section} chunks={detail.chunks} onSelect={select} />
            )}
          </>
        ) : loadingDetails ? (
          <p role="status">Loading sections…</p>
        ) : (
          <p>No sections are available.</p>
        )}
      </div>
    </div>
  );
  return (
    <div className="knowledge-document">
      <header className="knowledge-document-header">
        <div>
          <h1>{sourceTitle(detail.document)}</h1>
          <p>
            {detail.document.source_id} · revision {detail.document.revision || "Not reported"} ·{" "}
            {countLabel(detail.document.page_count, "page")}
          </p>
        </div>
        <DocumentFind detail={detail} />
      </header>
      {selection.legacy && (
        <p className="knowledge-selection-notice">
          This link uses a previous source selection. Open the current document or search for the passage.
        </p>
      )}
      <div className="knowledge-document-body">
        <SectionTree sections={detail.sections} selected={section?.section_id} query={q} loading={loadingDetails} />
        <ViewerSplit
          viewerId={`${detail.document.doc_id}:${detail.document.revision}`}
          content={content}
          page={(toggle) => (
            <>
              <PagePager
                pages={detail.document.page_count}
                page={selection.page}
                section={section?.title}
                flaggedPages={flags}
                figurePages={figures}
                hitPages={new Set(selection.passage ? [selection.page] : [])}
                onPage={onPage}
                toggle={toggle}
              />
              <p className="knowledge-proof-status" role="status">
                {proofBusy ? "Matching printed passage…" : ""}
              </p>
              {pageOutlet || (
                <PageCanvas
                  docId={detail.document.doc_id}
                  revision={detail.document.revision}
                  page={selection.page}
                  passage={selection.passage}
                />
              )}
            </>
          )}
        />
      </div>
      {loadingDetails && <p role="status">Loading source indexes…</p>}
    </div>
  );
}
