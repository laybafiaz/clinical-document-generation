"use client";
import { countLabel } from "@/lib/knowledge/labels";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useKnowledge } from "../KnowledgeProvider";
import { filterSourceDocuments, clearSourceFilters } from "@/lib/knowledge/filters";
import { sourceTitle, type SourceDocument } from "@/shared/knowledge/v2/model";
import { SelectField, SearchField } from "@/components/ui/fields";
import { labelClass, buttonClass } from "@/components/ui/classes";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Popover } from "@/components/ui/Popover";
function Flagged({ doc }: { doc: SourceDocument }) {
  const { reviews, historyError } = useKnowledge(),
    anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className={buttonClass("ghost", "sm")}
        ref={anchor}
        onClick={() => setOpen(true)}
        aria-label={`Flagged tables for ${sourceTitle(doc)}`}
      >
        {doc.tables_flagged}
      </button>
      <Popover open={open} anchorRef={anchor} onClose={() => setOpen(false)} title="Flagged tables">
        {historyError ? (
          <p>Review history is unavailable.</p>
        ) : (
          reviews?.flagged
            .filter((t) => t.doc_id === doc.doc_id)
            .map((t) => (
              <p key={t.table_id}>
                <Link
                  href={`/knowledge/sources/${encodeURIComponent(doc.doc_id)}?table=${encodeURIComponent(t.table_id)}&page=${t.page_start}`}
                >
                  {t.title || `Table on page ${t.page_start}`}
                </Link>
                <br />
                {t.reason || "Reason not reported"}
              </p>
            ))
        )}
      </Popover>
    </>
  );
}
export function SourcesView() {
  const state = useKnowledge(),
    query = useSearchParams(),
    path = usePathname(),
    router = useRouter();
  const visible = filterSourceDocuments(state.documents, state.filters, state.reviews?.feedback);
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(query.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.push(`${path}?${next}`);
  };
  if (state.status === "loading")
    return (
      <div className="knowledge-page" role="status">
        Loading sources…
      </div>
    );
  if (state.status === "error")
    return (
      <div className="knowledge-page" role="alert">
        {state.error}
        <button className={buttonClass("secondary")} onClick={state.reload}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="knowledge-page">
      <header>
        <h1>Sources</h1>
        <p>Read printed content, search passages and verify against the source page.</p>
      </header>
      <div className="knowledge-filters">
        {(
          [
            ["collection", "Collection", "collection"],
            ["type", "Document type", "document_type"],
            ["intake", "Intake", "intake"],
          ] as const
        ).map(([key, label, field]) => {
          const values = [
            ...new Set(state.documents.map((d) => d[field]).filter((v): v is string => Boolean(v))),
          ].sort();
          const rest = { ...state.filters, [key]: undefined };
          const candidates = filterSourceDocuments(state.documents, rest, state.reviews?.feedback);
          return (
            <label key={key} className={labelClass}>
              {label}
              <SelectField value={state.filters[key] || ""} onChange={(e) => update(key, e.target.value)}>
                <option value="">All</option>
                {values.map((value) => {
                  const count = candidates.filter((d) => d[field] === value).length;
                  return (
                    <option value={value} disabled={count === 0} key={value}>
                      {value.replaceAll("_", " ")} ({count})
                    </option>
                  );
                })}
              </SelectField>
            </label>
          );
        })}
        <label className={labelClass}>
          Review
          <SelectField value={state.filters.review || ""} onChange={(e) => update("review", e.target.value)}>
            <option value="">All</option>
            <option value="flagged">Has flagged tables</option>
            <option value="down" disabled={state.historyError || !state.reviews}>
              Has down votes
            </option>
          </SelectField>
        </label>
        <SearchField
          label="Find a document"
          placeholder="Find a document"
          value={state.filters.find || ""}
          onChange={(v) => update("find", v)}
        />
        <button
          className={buttonClass("ghost", "sm")}
          onClick={() => router.push(`${path}?${clearSourceFilters(new URLSearchParams(query.toString()))}`)}
        >
          Clear filters
        </button>
      </div>
      <p className="knowledge-count">
        {visible.length} of {countLabel(state.documents.length, "source")}
        {state.historyError && " · Feedback history unavailable"}
      </p>
      <table className="knowledge-catalog">
        <thead>
          <tr>
            <th>Source</th>
            <th>Type / collection</th>
            <th>Pages</th>
            <th>Sections</th>
            <th>Tables</th>
            <th>Flagged</th>
            <th>Intake</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((doc) => (
            <tr key={doc.doc_id}>
              <td>
                <Link href={`/knowledge/sources/${encodeURIComponent(doc.doc_id)}?${query}`} title={sourceTitle(doc)}>
                  {sourceTitle(doc)}
                </Link>
                <small>
                  {doc.source_id || doc.doc_id} · {doc.revision || "Revision not reported"}
                </small>
                <small>
                  {countLabel(doc.figure_count, "figure")}
                  {state.reviews &&
                    ` · ${countLabel(state.reviews.feedback.filter((f) => f.doc_id === doc.doc_id && f.vote === -1).length, "down vote")}`}
                </small>
              </td>
              <td>
                {doc.document_type?.replaceAll("_", " ") || "Not reported"}
                <small>{doc.collection || "Not reported"}</small>
              </td>
              <td>{doc.page_count}</td>
              <td>{doc.section_count}</td>
              <td>{doc.table_count}</td>
              <td>{doc.tables_flagged ? <Flagged doc={doc} /> : 0}</td>
              <td>
                <StatusBadge tone={doc.status === "parked" ? "warning" : "info"}>{doc.intake}</StatusBadge>
                <small>
                  {doc.status}
                  {doc.tags.unreadable_pages ? " · Some pages unreadable" : ""}
                </small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!visible.length && <p>No sources match these filters.</p>}
    </div>
  );
}
