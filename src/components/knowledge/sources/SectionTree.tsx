"use client";
import Link from "next/link";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import type { SourceSection } from "@/shared/knowledge/v2/model";
export function SectionTree({
  sections,
  selected,
  query,
  loading = false,
}: {
  sections: SourceSection[];
  selected: string | undefined;
  query: URLSearchParams;
  loading?: boolean;
}) {
  return (
    <nav aria-label="Source sections" className="knowledge-tree">
      {loading && <p role="status">Loading sections…</p>}
      {!sections.length ? (
        loading ? null : (
          <p>No sections are available.</p>
        )
      ) : (
        sections.map((section) => (
          <Link
            key={section.section_id}
            href={sourceDocumentHref(
              { docId: section.doc_id, page: section.page_start, sectionId: section.section_id },
              query,
            )}
            aria-current={selected === section.section_id ? "page" : undefined}
            title={section.title || section.path.join(" / ")}
            style={{ paddingLeft: Math.min(4, section.path.length - 1) * 12 + 8 }}
          >
            <span>{/^\d+(?:\.\d+)*\.?$/.test(section.path.at(-1) || "") ? section.path.at(-1) : ""}</span>
            <span>{section.title || "Untitled section"}</span>
          </Link>
        ))
      )}
    </nav>
  );
}
