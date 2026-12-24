"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { backend, type AppNotification } from "@/lib/client/backend";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/client/toast";
import {
  NOTIFICATIONS_CHANGED,
  NOTIFICATION_PREVIEW,
  NoticeTag,
  emptyHint,
  formatWhen,
  isPending,
  openSkillNotification,
  skillInitials,
  toneOf,
  unreadSummary,
} from "@/components/notifications";

const POLL_MS = 15_000;

export function NotificationBell() {
  const router = useRouter();
  const { user } = useAuth();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [marking, setMarking] = useState(false);

  const refresh = useCallback(() => {
    backend
      .notifications()
      .then((list) => {
        setItems(list.items);
        setUnread(list.unread_count);
      })
      .catch(() => {
        // The bell stays quiet when the list cannot be loaded. The next poll retries.
      });
  }, []);

  useEffect(() => {
    refresh();
    // Poll only while the tab is visible; catch up as soon as it is shown again.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, POLL_MS);
    function onVisible() {
      if (document.visibilityState === "visible") refresh();
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(NOTIFICATIONS_CHANGED, refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(NOTIFICATIONS_CHANGED, refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function openNotification(item: AppNotification) {
    setOpen(false);
    if (!item.read) {
      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, read: true } : row)));
      if (!item.done) setUnread((count) => Math.max(0, count - 1));
    }
    await openSkillNotification(item, (href) => router.push(href));
  }

  async function markAll() {
    if (marking) return;
    setMarking(true);
    // Shown read at once; the saved list replaces it when the write returns.
    setItems((current) => current.map((row) => ({ ...row, read: true })));
    setUnread(0);
    try {
      const list = await backend.markAllNotificationsRead();
      setItems(list.items);
      setUnread(list.unread_count);
      toast.success("All caught up");
    } catch {
      toast.error("Could not mark notifications read. Try again.");
      refresh();
    } finally {
      setMarking(false);
    }
  }

  const preview = items.slice(0, NOTIFICATION_PREVIEW);
  const hidden = Math.max(0, items.length - preview.length);
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className="relative grid h-9 w-9 place-items-center rounded-full border border-hairline bg-white text-[#374151] hover:bg-[#f3f4f6]"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((current) => !current);
          refresh();
        }}
      >
        <BellIcon />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 grid min-h-4 min-w-4 place-items-center rounded-full bg-[#111] px-1 text-[10px] font-semibold leading-4 text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 top-full z-40 mt-2 w-[380px] overflow-hidden rounded-2xl border border-hairline bg-white shadow-[0_16px_40px_rgba(17,17,17,0.12)]"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold tracking-[-0.01em] text-ink">Notifications</p>
              <p className="text-[12px] text-muted">{unreadSummary(unread)}</p>
            </div>
            {(unread > 0 || marking) && (
              <button
                type="button"
                disabled={marking}
                aria-busy={marking}
                className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-semibold text-[#111] underline decoration-[#d4d4d8] underline-offset-2 hover:decoration-[#111] disabled:cursor-default disabled:text-muted disabled:no-underline"
                onClick={() => void markAll()}
              >
                {marking && <span className="spinner" aria-hidden />}
                {marking ? "Marking All Read…" : "Mark All Read"}
              </button>
            )}
          </div>
          {preview.length === 0 ? (
            <div className="border-t border-hairline px-4 py-8 text-center">
              <p className="text-[13px] font-medium text-ink">No notifications</p>
              <p className="mt-1 text-[12px] leading-5 text-muted">{emptyHint(user?.persona)}</p>
            </div>
          ) : (
            <ul className="border-t border-hairline">
              {preview.map((item) => {
                const tone = toneOf(item);
                const pending = isPending(item);
                const rowClass = `flex w-full gap-3 px-4 py-3 text-left ${
                  item.done ? "cursor-default bg-white" : `transition-colors hover:bg-[#f8f8f9] ${pending ? "bg-[#fafafa]" : "bg-white"}`
                }`;
                const content = (
                  <>
                      <span
                        className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${tone.tile} ${
                          pending ? "" : "opacity-60"
                        }`}
                      >
                        {skillInitials(item.skill_name)}
                        {pending && (
                          <span
                            className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${tone.dot}`}
                            aria-label="Unread"
                          />
                        )}
                      </span>
                      <span className={`min-w-0 flex-1 ${item.done ? "opacity-70" : ""}`}>
                        <span className="flex items-start justify-between gap-3">
                          <span className={`truncate text-[13px] font-semibold ${item.done ? "text-[#6b7280]" : "text-ink"}`}>
                            {item.skill_name}
                          </span>
                          <span className="shrink-0 text-[11px] text-faint">{formatWhen(item.created_at)}</span>
                        </span>
                        <span className="mt-1 block">
                          <NoticeTag item={item} />
                        </span>
                        <span className={`mt-1 line-clamp-2 block text-[12px] leading-5 ${item.done ? "text-[#9ca3af]" : "text-[#4b5563]"}`}>
                          {item.body}
                        </span>
                      </span>
                  </>
                );
                return (
                  <li key={item.id} className="border-b border-hairline last:border-b-0">
                    {item.done ? (
                      <div className={rowClass} aria-disabled="true">
                        {content}
                      </div>
                    ) : (
                      <button type="button" className={rowClass} onClick={() => void openNotification(item)}>
                        {content}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {items.length > 0 && (
            <button
              type="button"
              className="flex w-full items-center justify-center border-t border-hairline bg-[#fafafa] px-4 py-2.5 text-[13px] font-semibold text-ink hover:bg-[#f3f4f6]"
              onClick={() => {
                setOpen(false);
                router.push("/notifications");
              }}
            >
              {hidden > 0 ? `See More (${hidden})` : "See More"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function BellIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" aria-hidden>
      <path
        d="M6 9.5a6 6 0 1 1 12 0c0 4 1.2 5.2 1.8 5.8H4.2C4.8 14.7 6 13.5 6 9.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M10 18.5a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
