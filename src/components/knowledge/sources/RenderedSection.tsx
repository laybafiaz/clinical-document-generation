"use client";
import { Fragment, createElement, type ReactNode, useSyncExternalStore, useEffect, useState } from "react";
import { sanitizeSourceHtml } from "@/lib/knowledge/sections";
import { tableRowPassage } from "@/lib/knowledge/table-row";
import { TableReviewTrigger } from "../TableReview";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { FigureImage } from "./FigureImage";
import type { SourceSection, SourceChunk } from "@/shared/knowledge/v2/model";
import { knowledgeClient } from "@/lib/knowledge/client";
import { figureName } from "@/lib/knowledge/figures";
const subscribe = () => () => {};
export type PassageSelection = { docId: string; candidatePages: number[]; passage: string };
export function RenderedSection({
  section,
  chunks,
  onSelect,
}: {
  section: SourceSection;
  chunks: SourceChunk[];
  onSelect: (selection: PassageSelection) => void;
}) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const sectionChunks = chunks.filter((chunk) => chunk.section_id === section.section_id);
  const [fallback, setFallback] = useState<{ key: string; html: string; error?: boolean } | null>(null);
  const key = JSON.stringify([section.doc_id, section.path]);
  // Table chunks carry printed HTML; section text chunks may not, and then the section read has it.
  const textWithoutHtml = sectionChunks.some(
    (chunk) => chunk.kind !== "table" && chunk.kind !== "figure" && !chunk.html,
  );
  const needsRead = !section.html && (!sectionChunks.length || textWithoutHtml);
  useEffect(() => {
    if (!needsRead) return;
    const abort = new AbortController();
    queueMicrotask(() => {
      if (abort.signal.aborted) return;
      knowledgeClient
        .call("read", { doc_id: section.doc_id, section_path: section.path }, { signal: abort.signal })
        .then((reply) => {
          if (!abort.signal.aborted) setFallback({ key, html: reply.section?.html || reply.html || "" });
        })
        .catch(() => {
          if (!abort.signal.aborted) setFallback({ key, html: "", error: true });
        });
    });
    return () => abort.abort();
  }, [needsRead, key, section.doc_id, section.path]);
  if (needsRead && fallback?.key !== key) return <p role="status">Loading printed section…</p>;
  if (needsRead && fallback?.error) return <p role="alert">Printed section is unavailable.</p>;
  const html = section.html
    ? section.html
    : needsRead
      ? fallback?.html
      : sectionChunks
          .map((chunk) => {
            if (chunk.kind === "figure") {
              const name = figureName(chunk.notes?.image);
              return name ? `<figure data-figure="${name}"></figure>` : "";
            }
            return chunk.html || `<p>${chunk.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p>`;
          })
          .join("\n");
  if (!ready) return <p role="status">Loading printed section…</p>;
  const parsed = new DOMParser().parseFromString(
    sanitizeSourceHtml(html || `<p>${section.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p>`),
    "text/html",
  );
  const tables = chunks.filter((chunk) => chunk.kind === "table" && chunk.section_id === section.section_id);
  let tableIndex = 0;
  function render(node: Node, key: string): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element)) return null;
    if (node.tagName === "FIGURE") {
      const name = node.getAttribute("data-figure");
      if (!name) return null;
      const chunk = chunks.find((c) => c.kind === "figure" && c.notes?.image === `figures/${name}`);
      return <FigureImage key={key} docId={section.doc_id} name={name} description={chunk?.text} />;
    }
    const props: Record<string, string | number> = { key };
    if (node.hasAttribute("rowspan")) props.rowSpan = Number(node.getAttribute("rowspan"));
    if (node.hasAttribute("colspan")) props.colSpan = Number(node.getAttribute("colspan"));
    const element = createElement(
      node.tagName.toLowerCase(),
      props,
      ...Array.from(node.childNodes).map((child, i) => render(child, `${key}-${i}`)),
    );
    if (node.tagName === "TABLE") {
      const table = tables[tableIndex++];
      if (table?.check_status === "flagged")
        return (
          <Fragment key={key}>
            <p>
              <StatusBadge tone="warning">Flagged</StatusBadge>{" "}
              {typeof table.notes?.reason === "string" ? table.notes.reason : "Printed values need review."}
            </p>
            {table.table_id && (
              <TableReviewTrigger
                tableId={table.table_id}
                onOpenPage={(page) =>
                  onSelect({
                    docId: section.doc_id,
                    candidatePages: [page],
                    passage: table.text.split(/\s+/).slice(0, 30).join(" "),
                  })
                }
              />
            )}{" "}
            {element}
          </Fragment>
        );
    }
    return element;
  }
  return (
    <div
      className="knowledge-printed"
      onClick={(event) => {
        const target = event.target as Element;
        if (target.closest("button,a")) return;
        const row = target.closest("tr"),
          paragraph = target.closest("p");
        const passage = row ? tableRowPassage(row) : paragraph?.textContent?.trim();
        if (passage)
          onSelect({
            docId: section.doc_id,
            candidatePages: Array.from(
              { length: section.page_end - section.page_start + 1 },
              (_, i) => section.page_start + i,
            ),
            passage: row ? passage : passage.split(/\s+/).slice(0, 30).join(" "),
          });
      }}
    >
      {Array.from(parsed.body.childNodes).map((node, i) => render(node, String(i)))}
    </div>
  );
}
