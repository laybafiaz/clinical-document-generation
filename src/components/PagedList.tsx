"use client";

import { useState } from "react";

export const LIST_PAGE = 8;
export const CARD_PAGE = 4;

export function PagedBlock<T>({
  rows,
  pageSize = CARD_PAGE,
  fill = false,
  barClassName,
  children,
}: {
  rows: T[];
  pageSize?: number;
  fill?: boolean;
  barClassName?: string;
  children: (rows: T[]) => React.ReactNode;
}) {
  const [page, setPage] = useState(0);
  const [seenLength, setSeenLength] = useState(rows.length);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  // A row added to the list opens its page; a shorter list keeps the page in range.
  if (rows.length !== seenLength) {
    setSeenLength(rows.length);
    setPage(rows.length > seenLength ? Math.max(0, pageCount - 1) : Math.min(page, pageCount - 1));
  }
  const current = Math.min(page, pageCount - 1);
  const start = current * pageSize;

  const bar = (
    <PageBar
      start={start}
      end={Math.min(start + pageSize, rows.length)}
      total={rows.length}
      pageCount={pageCount}
      current={current}
      onPage={setPage}
      className={barClassName}
    />
  );

  if (!fill) {
    return (
      <>
        {children(rows.slice(start, start + pageSize))}
        {bar}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children(rows.slice(start, start + pageSize))}</div>
      {bar}
    </div>
  );
}

export function PageBar({
  start,
  end,
  total,
  pageCount,
  current,
  onPage,
  className,
}: {
  start: number;
  end: number;
  total: number;
  pageCount: number;
  current: number;
  onPage: (page: number) => void;
  className?: string;
}) {
  if (pageCount <= 1) return null;
  return (
    <div
      className={`flex shrink-0 items-center justify-between gap-3 border-t border-hairline px-5 py-2.5 text-[12px] text-muted ${className ?? ""}`}
    >
      <span>
        {start + 1}–{end} of {total}
      </span>
      <div className="flex gap-2">
        <button type="button" className="btn btn-secondary" disabled={current === 0} onClick={() => onPage(current - 1)}>
          Previous
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={current >= pageCount - 1}
          onClick={() => onPage(current + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}
