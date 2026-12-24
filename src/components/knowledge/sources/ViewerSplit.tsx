"use client";
import { useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { buttonClass } from "@/components/ui/classes";

const DEFAULT_PAGE_PERCENT = 38;
const MIN_PANE_PX = 280;
const DIVIDER_PX = 8;

export function ViewerSplit({
  viewerId,
  content,
  page,
}: {
  viewerId: string;
  content: ReactNode;
  page: (toggle: ReactNode) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const pageId = useId();
  const [width, setWidth] = useState(0);
  const [preferred, setPreferred] = useState(DEFAULT_PAGE_PERCENT);
  const [collapsed, setCollapsed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const wasCollapsed = useRef(false);
  const drag = useRef<{ id: number; x: number; percent: number; available: number } | null>(null);
  const storageKey = `knowledge:viewer-split:${viewerId}`;

  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      setWidth(root.current?.getBoundingClientRect().width ?? 0);
      drag.current = null;
      setDragging(false);
    };
    const frame = requestAnimationFrame(() => {
      if (!live) return;
      try {
        const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? "null");
        if (typeof stored === "number" && Number.isFinite(stored) && stored > 0 && stored <= 70) setPreferred(stored);
      } catch {
        /* Storage is optional; the default still renders. */
      }
      measure();
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (root.current) observer?.observe(root.current);
    window.addEventListener("resize", measure);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [storageKey]);

  useLayoutEffect(() => {
    if (collapsed) showButton.current?.focus();
    else if (wasCollapsed.current) hideButton.current?.focus();
    wasCollapsed.current = collapsed;
  }, [collapsed]);

  const available = Math.max(0, width - DIVIDER_PX);
  const pageMinimum = typeof window !== "undefined" && window.innerWidth >= 1440 ? 420 : MIN_PANE_PX;
  const stacked = available < MIN_PANE_PX + pageMinimum;
  const minimum = available ? (100 * pageMinimum) / available : 50;
  const maximum = Math.min(70, available ? 100 - (100 * MIN_PANE_PX) / available : 50);
  const percent = stacked ? DEFAULT_PAGE_PERCENT : Math.min(maximum, Math.max(minimum, preferred));
  function choose(value: number) {
    setPreferred(value);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      /* Keep working without storage. */
    }
  }
  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div
      ref={root}
      data-viewer-layout={collapsed ? "collapsed" : stacked ? "stacked" : "split"}
      data-dragging={dragging || undefined}
      className="viewer-split"
      style={
        !collapsed && !stacked
          ? {
              gridTemplateColumns: `minmax(280px, ${100 - percent}fr) ${DIVIDER_PX}px minmax(${pageMinimum}px, ${percent}fr)`,
            }
          : undefined
      }
    >
      <div className="viewer-content">
        {collapsed && (
          <div className="flex justify-end border-b border-border-default bg-surface-base p-2">
            <button
              ref={showButton}
              type="button"
              aria-controls={pageId}
              aria-expanded={false}
              className={buttonClass("secondary", "sm")}
              onClick={() => setCollapsed(false)}
            >
              Show page
            </button>
          </div>
        )}
        {content}
      </div>
      {!collapsed && !stacked && (
        <div
          role="separator"
          tabIndex={0}
          aria-label="Resize source page pane"
          aria-orientation="vertical"
          aria-controls={pageId}
          aria-valuenow={Math.round(percent)}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          aria-valuetext={`${Math.round(percent)} percent source page width`}
          title="Drag to resize. Arrow keys move 5 percent; Home and End go to limits. Double-click to reset."
          className="viewer-divider"
          onDoubleClick={() => choose(DEFAULT_PAGE_PERCENT)}
          onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case "ArrowLeft":
                next = percent + 5;
                break;
              case "ArrowRight":
                next = percent - 5;
                break;
              case "Home":
                next = maximum;
                break;
              case "End":
                next = minimum;
                break;
              default:
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            choose(Math.min(maximum, Math.max(minimum, next)));
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, percent, available };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            const next = start.percent - (100 * (event.clientX - start.x)) / start.available;
            choose(Math.min(maximum, Math.max(minimum, next)));
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
      )}
      <div id={pageId} className="viewer-page" hidden={collapsed}>
        {page(
          <button
            ref={hideButton}
            type="button"
            aria-controls={pageId}
            aria-expanded={true}
            className={buttonClass("secondary", "sm")}
            onClick={() => setCollapsed(true)}
          >
            Hide page
          </button>,
        )}
      </div>
    </div>
  );
}
