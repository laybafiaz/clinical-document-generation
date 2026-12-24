"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { subscribeToasts, type ToastItem } from "@/lib/client/toast";

import { createPortal } from "react-dom";
import { useSyncExternalStore } from "react";
const subscribeHost = () => () => {};
const SHOW_MS = 3000;

const TONE: Record<ToastItem["tone"], { box: string; icon: string }> = {
  success: { box: "border-[#bbf7d0] bg-[#ecfdf3] text-[#05603a]", icon: "text-[#12b76a]" },
  info: { box: "border-hairline bg-white text-[#111]", icon: "text-[#6b38fb]" },
  error: { box: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]", icon: "text-[#f04438]" },
};

function Icon({ tone }: { tone: ToastItem["tone"] }) {
  if (tone === "error") {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v5M12 16.5v.5" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 2.6 2.6L16 9.6" />
    </svg>
  );
}

/** Stacks confirmations in the bottom-right corner; each clears itself after a few seconds. */
export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);

  const origins = useRef(new Map<number, HTMLElement>());
  const dismiss = useCallback((id: number) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(`[data-toast-id="${id}"]`)) origins.current.get(id)?.focus();
    origins.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const unsubscribe = subscribeToasts((item) => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        const prior = active.closest<HTMLElement>("[data-toast-id]");
        origins.current.set(item.id, prior ? (origins.current.get(Number(prior.dataset.toastId)) ?? active) : active);
      }
      setItems((current) => [...current.slice(-2), item]);
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        dismiss(item.id);
      }, SHOW_MS);
      timers.current.add(timer);
    });
    const pending = timers.current;
    return () => {
      unsubscribe();
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, [dismiss]);

  const ready = useSyncExternalStore(
    subscribeHost,
    () => true,
    () => false,
  );
  return ready
    ? createPortal(
        <div
          className="pointer-events-none fixed right-4 bottom-16 z-[60] flex w-[320px] max-w-[calc(100vw-2rem)] flex-col gap-2"
          aria-live="polite"
          role="status"
        >
          {items.map((item) => (
            <div
              key={item.id}
              data-toast-id={item.id}
              className={`toast-in pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium leading-5 shadow-[0_8px_24px_rgba(17,17,17,0.10)] ${TONE[item.tone].box}`}
            >
              <span className={`mt-0.5 ${TONE[item.tone].icon}`}>
                <Icon tone={item.tone} />
              </span>
              <span className="min-w-0 flex-1">{item.message}</span>
              <button
                type="button"
                aria-label="Dismiss"
                className="-mr-1 shrink-0 rounded px-1 text-[15px] leading-5 opacity-60 hover:opacity-100"
                onClick={() => dismiss(item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )
    : null;
}
