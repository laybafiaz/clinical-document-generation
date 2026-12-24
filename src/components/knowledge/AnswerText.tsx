"use client";
import Link from "next/link";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
export function verifiedNumberTokens(answer: ToolResponse<"answer">): string[] {
  return [
    ...new Set(
      answer.citations.flatMap((c) =>
        c.checks.filter((check) => check.found && check.verdict === "printed").map((check) => check.token),
      ),
    ),
  ];
}
export function AnswerText({ answer, onCitation }: { answer: ToolResponse<"answer">; onCitation?: () => void }) {
  const accepted = new Set(verifiedNumberTokens(answer));
  const failed = new Map(
    answer.citations.flatMap((c) =>
      c.checks.filter((n) => !n.found || n.verdict !== "printed").map((n) => [n.token, n.reason || n.verdict] as const),
    ),
  );
  const text = answer.answer.split(/([+-]?\d[\d,]*(?:\.\d+)?)/g);
  return (
    <div className="knowledge-answer">
      <p>
        <strong>{answer.status.replaceAll("_", " ")}</strong>
      </p>
      <p>
        {text.map((part, i) =>
          accepted.has(part) && !failed.has(part) ? (
            <span key={i} className="knowledge-number-checked" title="Checked against printed words">
              {part}
            </span>
          ) : failed.has(part) ? (
            <span key={i} className="knowledge-number-unverified" title={failed.get(part)}>
              {part}
            </span>
          ) : (
            part
          ),
        )}
      </p>
      <ol>
        {answer.citations.map((c) => (
          <li key={c.n}>
            <Link
              href={sourceDocumentHref({
                docId: c.doc_id,
                page: c.page,
                chunkId: c.chunk_id,
                sectionId: c.section_id || undefined,
                tableId: c.table_id || undefined,
                passage: c.passage,
              })}
              onClick={onCitation}
            >
              [{c.n}] {c.source_id || c.doc_id} · page {c.page}
            </Link>
            <blockquote>{c.passage}</blockquote>
            {c.checks
              .filter((n) => n.verdict !== "printed")
              .map((n, i) => (
                <small key={i}>
                  {n.token}: {n.reason || n.verdict}
                </small>
              ))}
          </li>
        ))}
      </ol>
    </div>
  );
}
