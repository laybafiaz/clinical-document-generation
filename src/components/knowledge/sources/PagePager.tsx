"use client";
import { useState, type ReactNode } from "react";
import { buttonClass, fieldClass } from "@/components/ui/classes";
import { Icon } from "@/components/ui/Icon";
export function PagePager({
  pages,
  page,
  section,
  flaggedPages,
  figurePages,
  hitPages,
  onPage,
  toggle,
}: {
  pages: number;
  page: number;
  section?: string;
  flaggedPages: Set<number>;
  figurePages: Set<number>;
  hitPages: Set<number>;
  onPage: (page: number) => void;
  toggle?: ReactNode;
}) {
  const [input, setInput] = useState<{ page: number; draft: string; error: string }>({
    page,
    draft: String(page),
    error: "",
  });
  const draft = input.page === page ? input.draft : String(page);
  const jump = () => {
    const value = Number(draft);
    if (!/^\d+$/.test(draft) || !Number.isInteger(value) || value < 1 || value > pages)
      setInput({ page, draft, error: `Enter a page from 1 to ${pages}.` });
    else {
      setInput({ page, draft, error: "" });
      onPage(value);
    }
  };
  return (
    <div
      className="knowledge-pager"
      onKeyDown={(e) => {
        if ((e.target as Element).matches("input,textarea,select")) return;
        const next =
          e.key === "Home"
            ? 1
            : e.key === "End"
              ? pages
              : e.key === "ArrowLeft"
                ? Math.max(1, page - 1)
                : e.key === "ArrowRight"
                  ? Math.min(pages, page + 1)
                  : null;
        if (next !== null) {
          e.preventDefault();
          onPage(next);
        }
      }}
    >
      <div className="knowledge-pager-controls">
        {toggle}
        <button
          aria-label="Previous page"
          className={buttonClass("ghost", "sm")}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <Icon name="back" size={14} />
        </button>
        <label>
          Page{" "}
          <input
            className={fieldClass}
            aria-label="Page number"
            type="number"
            min={1}
            max={pages}
            value={draft}
            onChange={(e) => setInput({ page, draft: e.target.value, error: "" })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jump();
              }
              e.stopPropagation();
            }}
          />
        </label>
        <span>of {pages}</span>
        <button
          aria-label="Next page"
          className={buttonClass("ghost", "sm")}
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          <Icon name="arrow" size={14} />
        </button>
        <span title={section}>{section}</span>
      </div>
      {input.page === page && input.error && <p role="alert">{input.error}</p>}
      <div className="knowledge-page-positions" role="group" aria-label="Page positions">
        {Array.from({ length: pages }, (_, i) => i + 1).map((n) => {
          const labels = [
            hitPages.has(n) ? "search hit" : "",
            flaggedPages.has(n) ? "flagged table" : "",
            figurePages.has(n) ? "figure" : "",
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <button
              key={n}
              type="button"
              tabIndex={page === n ? 0 : -1}
              aria-label={`Page ${n}${labels ? `, ${labels}` : ""}`}
              title={`Page ${n}${labels ? `: ${labels}` : ""}`}
              data-current={page === n}
              data-hit={hitPages.has(n)}
              data-flagged={flaggedPages.has(n)}
              data-figure={figurePages.has(n)}
              onClick={() => onPage(n)}
            />
          );
        })}
      </div>
      <p className="knowledge-count">Search hits · Flagged tables · Figures</p>
    </div>
  );
}
