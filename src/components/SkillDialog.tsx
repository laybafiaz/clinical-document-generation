"use client";

import { useEffect, type ReactNode } from "react";

export function SkillDialog({
  title,
  eyebrow,
  labelledBy,
  wide,
  tall,
  fill,
  compact,
  onClose,
  children,
  footer,
}: {
  title: string;
  eyebrow?: string;
  labelledBy: string;
  wide?: boolean;
  tall?: boolean;
  /** Nearly the whole viewport, for side-by-side reading. */
  fill?: boolean;
  /** One-line header so the content gets the height. */
  compact?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`modal overflow-hidden ${
          fill
            ? "h-[92vh] max-h-[92vh] max-w-[min(96vw,1440px)]"
            : `${wide ? "max-w-[1100px]" : "max-w-[480px]"} ${tall ? "h-[min(88vh,860px)] max-h-[88vh]" : ""}`
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
      >
        <div
          className={`flex shrink-0 justify-between gap-4 border-b border-hairline ${compact ? "items-center px-5 py-2.5" : "items-start px-6 py-4"}`}
        >
          <div className={`min-w-0 ${compact ? "flex items-baseline gap-2" : ""}`}>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h2
              id={labelledBy}
              className={`font-semibold tracking-[-0.02em] text-[#111] ${compact ? "text-[15px]" : "mt-1 text-[18px]"}`}
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className={`grid shrink-0 place-items-center rounded-full border border-hairline text-[#3f3f46] hover:bg-[#f4f4f5] ${compact ? "h-7 w-7" : "h-8 w-8"}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className={`min-h-0 flex-1 ${tall || fill ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}>{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-hairline px-6 py-3">{footer}</div>}
      </div>
    </div>
  );
}
