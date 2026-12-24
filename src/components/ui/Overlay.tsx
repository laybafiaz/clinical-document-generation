"use client";
import { useLayoutEffect, useRef, useId, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { buttonClass } from "./classes";
import { Icon } from "./Icon";
const layers: { root: HTMLElement; modal: boolean }[] = [];
const originalInert = new Map<HTMLElement, boolean>();
let overflow = "",
  padding = "";
const subscribe = () => () => {};
const focusables = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
    ),
  ).filter((el) => !el.closest("[hidden]"));
function reconcile() {
  const top = [...layers].reverse().find((l) => l.modal);
  for (const [element, value] of originalInert) element.inert = value;
  if (top)
    for (const element of Array.from(document.body.children))
      if (element instanceof HTMLElement && !element.contains(top.root)) {
        if (!originalInert.has(element)) originalInert.set(element, element.inert);
        element.inert = true;
      }
  if (!top) originalInert.clear();
}
export interface OverlayProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  label?: string;
  children: ReactNode;
  anchorRef?: RefObject<HTMLElement | null>;
  initialFocus?: boolean;
  role?: "dialog" | "listbox" | "region";
  id?: string;
  className?: string;
}
export function Overlay({
  open,
  onClose,
  title,
  label,
  children,
  anchorRef,
  initialFocus = true,
  role = "dialog",
  id,
  className = "",
  kind,
}: { kind: "popover" | "drawer" | "modal" } & OverlayProps) {
  const panel = useRef<HTMLDivElement>(null),
    close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  const ready = useSyncExternalStore(
      subscribe,
      () => true,
      () => false,
    ),
    titleId = useId();
  useLayoutEffect(() => {
    if (!open || !ready || !panel.current) return;
    const root = panel.current,
      modal = kind !== "popover",
      trigger = anchorRef?.current ?? (document.activeElement as HTMLElement | null);
    const entry = { root, modal };
    const locked = layers.some((l) => l.modal);
    if (modal && !locked) {
      overflow = document.body.style.overflow;
      padding = document.body.style.paddingRight;
      const width = window.innerWidth - document.documentElement.clientWidth;
      document.body.style.overflow = "hidden";
      if (width > 0 && document.documentElement.clientWidth > 0) document.body.style.paddingRight = `${width}px`;
    }
    layers.push(entry);
    reconcile();
    root.parentElement!.style.zIndex = String(70 + layers.length * 2);
    function place() {
      if (!anchorRef?.current) return;
      const r = anchorRef.current.getBoundingClientRect();
      root.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - root.offsetWidth - 8))}px`;
      root.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - root.offsetHeight - 8))}px`;
    }
    place();
    if (initialFocus) (focusables(root)[0] ?? root).focus({ preventScroll: true });
    function key(e: KeyboardEvent) {
      if (layers.at(-1) !== entry) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab" && modal) {
        const all = focusables(root),
          first = all[0] ?? root,
          last = all.at(-1) ?? root;
        if (
          !all.length ||
          (e.shiftKey && document.activeElement === first) ||
          (!e.shiftKey && document.activeElement === last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    }
    function outside(e: PointerEvent) {
      if (
        layers.at(-1) === entry &&
        !root.contains(e.target as Node) &&
        !anchorRef?.current?.contains(e.target as Node)
      ) {
        e.preventDefault();
        close.current();
      }
    }
    function trap(e: FocusEvent) {
      if (modal && layers.at(-1) === entry && !root.contains(e.target as Node))
        (focusables(root)[0] ?? root).focus({ preventScroll: true });
    }
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", trap);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(root);
    return () => {
      layers.splice(layers.indexOf(entry), 1);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", trap);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      observer?.disconnect();
      reconcile();
      if (modal && !layers.some((l) => l.modal)) {
        document.body.style.overflow = overflow;
        document.body.style.paddingRight = padding;
      }
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open, ready, kind, initialFocus, anchorRef]);
  if (!ready || !open) return null;
  return createPortal(
    <div data-overlay-portal={kind} className={`knowledge-overlay knowledge-${kind} ${className}`}>
      <div
        ref={panel}
        id={id}
        role={role}
        tabIndex={-1}
        aria-modal={kind === "popover" ? undefined : true}
        aria-label={label}
        aria-labelledby={role === "dialog" ? titleId : undefined}
        className="knowledge-overlay-panel"
      >
        {role === "dialog" && (
          <header className="knowledge-overlay-heading">
            <h2 id={titleId}>{title || label}</h2>
            <button
              type="button"
              className={buttonClass("ghost", "sm")}
              aria-label={`Close ${title || label}`}
              onClick={onClose}
            >
              <Icon name="close" size={16} />
            </button>
          </header>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}
