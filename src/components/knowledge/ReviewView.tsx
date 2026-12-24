"use client";
import { countLabel, reviewReason } from "@/lib/knowledge/labels";
import { SelectField, SearchField, CheckboxField } from "@/components/ui/fields";
import { StatusBadge } from "@/components/ui/StatusBadge";
import Link from "next/link";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useKnowledge } from "./KnowledgeProvider";
import { filterSourceDocuments } from "@/lib/knowledge/filters";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { TableReviewTrigger } from "./TableReview";
import { Drawer } from "@/components/ui/Drawer";
import { buttonClass, labelClass } from "@/components/ui/classes";
import type { Schema } from "@/shared/knowledge/v2/types";
export function ReviewView() {
  const state = useKnowledge(),
    query = useSearchParams(),
    router = useRouter();
  const view = query.get("view") || "flagged",
    unreviewed = query.get("unreviewed") === "1",
    [detail, setDetail] = useState<Schema<"ReviewFeedback"> | null>(null);
  const ids = new Set(
    filterSourceDocuments(state.documents, state.filters, state.reviews?.feedback).map((d) => d.doc_id),
  );
  const flags =
    state.reviews?.flagged.filter((t) => ids.has(t.doc_id) && (!unreviewed || t.review?.state === "not_reviewed")) ||
    [];
  const set = (key: string, value: string) => {
    const q = new URLSearchParams(query.toString());
    if (value) q.set(key, value);
    else q.delete(key);
    router.push(`/knowledge/quality/review?${q}`);
  };
  return (
    <div className="knowledge-page">
      <h1>Review</h1>
      <p>Flagged tables and recorded feedback. Review does not change automatic checks.</p>
      <div className="knowledge-filters">
        {(
          [
            ["collection", "Collection", "collection"],
            ["type", "Document type", "document_type"],
            ["intake", "Intake", "intake"],
          ] as const
        ).map(([key, label, field]) => (
          <label key={key} className={labelClass}>
            {label}
            <SelectField value={state.filters[key] || ""} onChange={(e) => set(key, e.target.value)}>
              <option value="">All</option>
              {[...new Set(state.documents.map((d) => d[field]).filter(Boolean))].map((value) => (
                <option key={value} value={value!}>
                  {value}
                </option>
              ))}
            </SelectField>
          </label>
        ))}
        <SearchField
          label="Find a source"
          placeholder="Find a source"
          value={state.filters.find || ""}
          onChange={(value) => set("find", value)}
        />
      </div>
      <div role="tablist" aria-label="Review views">
        {["flagged", "feedback"].map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            className={buttonClass(view === v ? "primary" : "ghost", "sm")}
            onClick={() => set("view", v)}
          >
            {v === "flagged" ? "Flagged tables" : "Feedback"}
          </button>
        ))}
      </div>
      {state.historyError ? (
        <p role="alert">
          Review history is unavailable.{" "}
          <button onClick={() => void state.refreshReviews().catch(() => {})}>Try again</button>
        </p>
      ) : !state.reviews ? (
        <p role="status">Loading review history…</p>
      ) : view === "flagged" ? (
        <>
          <label className="inline-flex items-center gap-2 text-13 text-text-secondary">
            <CheckboxField checked={unreviewed} onChange={(e) => set("unreviewed", e.target.checked ? "1" : "")} /> Not
            reviewed only
          </label>
          <p className="knowledge-count">{countLabel(flags.length, "flagged table")}</p>
          {flags.map((table) => (
            <article key={table.table_id} className="knowledge-table">
              <h2>{table.title || `Table on page ${table.page_start}`}</h2>
              <p>
                {table.source_id || table.doc_id} · pages {table.page_start}–{table.page_end}
              </p>
              <p>
                {reviewReason(table.reason_code)}: {table.reason || "Reason not reported"}
              </p>
              <p>
                <StatusBadge tone={table.review?.state === "confirmed" ? "success" : "warning"}>
                  {table.review?.state.replaceAll("_", " ") || "Review state unavailable"}
                </StatusBadge>
                {table.review?.user && ` · ${table.review.user}`}
                {table.review?.at && ` · ${new Date(table.review.at).toLocaleString()}`}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  className={buttonClass("ghost", "sm")}
                  href={sourceDocumentHref({ docId: table.doc_id, page: table.page_start, tableId: table.table_id })}
                >
                  Open source page
                </Link>
                <TableReviewTrigger
                  tableId={table.table_id}
                  onOpenPage={(page) =>
                    router.push(sourceDocumentHref({ docId: table.doc_id, page, tableId: table.table_id }))
                  }
                />
              </div>
            </article>
          ))}
          {!flags.length && <p>No flagged tables match this scope.</p>}
        </>
      ) : (
        <>
          <p className="knowledge-count">Latest feedback, up to 500 items.</p>
          {state.reviews.feedback
            .filter((f) => !f.doc_id || ids.has(f.doc_id))
            .map((item, i) => (
              <article className="knowledge-chunk" key={i}>
                <button className={buttonClass("ghost", "sm")} onClick={() => setDetail(item)}>
                  {item.target.kind} · {item.target.id} · {item.vote === 1 ? "Positive" : "Problem"}
                </button>
                <p>
                  {item.user || "User not reported"} · {new Date(item.at).toLocaleString()}
                </p>
                <p>{item.comment || "No comment"}</p>
              </article>
            ))}
        </>
      )}
      <Drawer open={Boolean(detail)} title="Feedback details" onClose={() => setDetail(null)}>
        {detail && (
          <>
            <p>
              {detail.target.kind} · {detail.target.id}
            </p>
            <p>
              {detail.user || "User not reported"} · {detail.at}
            </p>
            <p>{detail.comment || "No comment"}</p>
            {detail.doc_id && (
              <Link
                href={sourceDocumentHref({
                  docId: detail.doc_id,
                  page: 1,
                  tableId: detail.target.kind === "table" ? detail.target.id : undefined,
                  chunkId: detail.target.kind === "chunk" ? detail.target.id : undefined,
                })}
              >
                Open source
              </Link>
            )}
          </>
        )}
      </Drawer>
    </div>
  );
}
