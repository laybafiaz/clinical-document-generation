"use client";
import { FeedbackControls } from "../FeedbackControls";
import { TableReviewTrigger } from "../TableReview";
import { countLabel } from "@/lib/knowledge/labels";
import Link from "next/link";
import { useState } from "react";
import type { SourceChunk, SourceSection } from "@/shared/knowledge/v2/model";
import { tableTitle } from "@/lib/knowledge/tables";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RenderedSection, type PassageSelection } from "./RenderedSection";
export function TablesList({
  chunks,
  onSelect,
  query,
}: {
  chunks: SourceChunk[];
  onSelect: (selection: PassageSelection) => void;
  query: URLSearchParams;
}) {
  const [page, setPage] = useState(0);
  const tables = chunks.filter((c) => c.kind === "table"),
    count = Math.max(1, Math.ceil(tables.length / 50)),
    at = Math.min(page, count - 1);
  return (
    <div>
      {tables.slice(at * 50, at * 50 + 50).map((table) => {
        const section: SourceSection = {
          section_id: table.section_id || table.chunk_id,
          doc_id: table.doc_id,
          parent_id: null,
          path: table.section_path,
          title: tableTitle(table),
          page_start: table.page_start,
          page_end: table.page_end,
          text: table.text,
          html: table.html || "",
        };
        return (
          <details
            key={table.chunk_id}
            className="knowledge-table"
            onClick={(e) => {
              if ((e.target as Element).tagName !== "SUMMARY") return;
              const container = e.currentTarget;
              const summary = container.querySelector("summary")!;
              const top = summary.getBoundingClientRect().top;
              requestAnimationFrame(() => {
                const scroller = container.closest(".knowledge-reader-scroll");
                if (scroller) scroller.scrollTop += summary.getBoundingClientRect().top - top;
              });
            }}
          >
            <summary>
              {tableTitle(table)} · pages {table.page_start}–{table.page_end}{" "}
              <StatusBadge tone={table.check_status === "flagged" ? "warning" : "success"}>
                {table.check_status || "Not reported"}
              </StatusBadge>
            </summary>
            <p>{typeof table.notes?.reason === "string" ? table.notes.reason : ""}</p>
            <p>
              Rows: {String(table.notes?.row_count ?? "Not reported")} · Columns:{" "}
              {String(table.notes?.col_count ?? "Not reported")} · Numbers:{" "}
              {String(table.notes?.numbers_found ?? "Not reported")} /{" "}
              {String(table.notes?.numbers_total ?? "Not reported")}
            </p>
            {typeof table.notes?.continued_from === "string" && (
              <Link
                href={sourceDocumentHref(
                  {
                    docId: table.doc_id,
                    page:
                      chunks.find((c) => c.table_id === table.notes?.continued_from)?.page_start || table.page_start,
                    tableId: table.notes.continued_from,
                  },
                  query,
                )}
              >
                Continued from previous table
              </Link>
            )}
            <FeedbackControls target={{ kind: "chunk", id: table.chunk_id }} label={tableTitle(table)} />
            {table.table_id && (
              <TableReviewTrigger
                tableId={table.table_id}
                onOpenPage={(page) =>
                  onSelect({
                    docId: table.doc_id,
                    candidatePages: [page],
                    passage: table.text.split(/\s+/).slice(0, 30).join(" "),
                  })
                }
              />
            )}
            <RenderedSection section={section} chunks={[table]} onSelect={onSelect} />
          </details>
        );
      })}
      <p>
        {countLabel(tables.length, "table")} · page {at + 1} of {count}
      </p>
      <button disabled={!at} onClick={() => setPage(at - 1)}>
        Previous tables
      </button>
      <button disabled={at >= count - 1} onClick={() => setPage(at + 1)}>
        Next tables
      </button>
    </div>
  );
}
