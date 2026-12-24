"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { backend, type AppNotification } from "@/lib/client/backend";
import {
  NoticeTag,
  announceNotificationsChanged,
  emptyHint,
  formatWhen,
  isPending,
  openSkillNotification,
  skillInitials,
  toneOf,
  unreadSummary,
} from "@/components/notifications";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/client/toast";

const PAGE_SIZE = 10;

function summary(unread: number, total: number, state: "loading" | "ready" | "failed", persona?: string | null): string {
  if (state !== "ready") return "Updates meant for you.";
  if (total === 0) return emptyHint(persona);
  if (unread > 0) return `${unreadSummary(unread)}.`;
  return "You're caught up. Earlier notifications stay here.";
}

export function NotificationInbox() {
  const router = useRouter();
  const { user } = useAuth();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [marking, setMarking] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [page, setPage] = useState(0);

  const refresh = useCallback(() => {
    backend
      .notifications()
      .then((list) => {
        setItems(list.items);
        setUnread(list.unread_count);
        setState("ready");
      })
      .catch(() => setState("failed"));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function openNotification(item: AppNotification) {
    if (!item.read) {
      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, read: true } : row)));
      if (!item.done) setUnread((count) => Math.max(0, count - 1));
    }
    await openSkillNotification(item, (href) => router.push(href));
    announceNotificationsChanged();
  }

  async function markAll() {
    if (marking) return;
    setMarking(true);
    // Shown read at once; the saved list replaces it when the write returns.
    setItems((current) => current.map((row) => ({ ...row, read: true })));
    try {
      const list = await backend.markAllNotificationsRead();
      setItems(list.items);
      setUnread(list.unread_count);
      announceNotificationsChanged();
      toast.success("All caught up");
    } catch {
      toast.error("Could not mark notifications read. Try again.");
      refresh();
    } finally {
      setMarking(false);
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-[680px] px-6 py-8">
        <header className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-semibold tracking-[-0.035em] text-ink">Notifications</h1>
            <p className="mt-1.5 text-[14px] leading-5 text-muted">{summary(unread, items.length, state, user?.persona)}</p>
          </div>
          {(unread > 0 || marking) && (
            <button
              type="button"
              className="btn btn-secondary inline-flex items-center gap-2"
              disabled={marking}
              aria-busy={marking}
              onClick={() => void markAll()}
            >
              {marking && <span className="spinner" aria-hidden />}
              {marking ? "Marking All Read…" : "Mark All Read"}
            </button>
          )}
        </header>

        <div className="mt-6">
          {state === "loading" && (
            <div className="grid gap-3">
              {[0, 1, 2].map((row) => (
                <div key={row} className="h-[84px] animate-pulse rounded-2xl border border-hairline bg-white" />
              ))}
            </div>
          )}

          {state === "failed" && (
            <div className="rounded-2xl border border-hairline bg-white px-5 py-6 text-center">
              <p className="text-[14px] font-medium">Could not load notifications.</p>
              <button type="button" className="btn btn-secondary mt-3" onClick={refresh}>
                Try Again
              </button>
            </div>
          )}

          {state === "ready" && items.length === 0 && (
            <div className="rounded-2xl border border-dashed border-[#d4d4d8] bg-white px-6 py-12 text-center">
              <p className="text-[15px] font-semibold tracking-[-0.01em]">No notifications yet</p>
              <p className="mx-auto mt-1.5 max-w-[320px] text-[13px] leading-5 text-muted">{emptyHint(user?.persona)}</p>
            </div>
          )}

          {state === "ready" && items.length > 0 && (
            <NotificationPages
              items={items}
              page={page}
              onPage={setPage}
              onOpen={(item) => void openNotification(item)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function NotificationPages({
  items,
  page,
  onPage,
  onOpen,
}: {
  items: AppNotification[];
  page: number;
  onPage: (page: number) => void;
  onOpen: (item: AppNotification) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const start = current * PAGE_SIZE;
  const visible = items.slice(start, start + PAGE_SIZE);

  return (
    <>
      <ul className="grid gap-2.5">
        {visible.map((item) => {
          const tone = toneOf(item);
          const rowClass = `group flex w-full items-center gap-4 rounded-2xl border px-4 py-3.5 text-left ${
            item.done
              ? "cursor-default border-hairline bg-[#fafafa]"
              : `shadow-[0_1px_2px_rgba(17,17,17,0.04)] transition hover:-translate-y-px hover:shadow-[0_8px_24px_rgba(17,17,17,0.06)] ${
                  item.read ? "border-hairline bg-white" : "border-[#e4e4e7] bg-[#fcfcfd]"
                }`
          }`;
          const content = (
            <>
                <span
                  className={`relative grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[12px] font-semibold ${tone.tile} ${
                    isPending(item) ? "" : "opacity-60"
                  }`}
                >
                  {skillInitials(item.skill_name)}
                  {isPending(item) && (
                    <span
                      className={`absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full border-2 border-white ${tone.dot}`}
                      aria-label="Unread"
                    />
                  )}
                </span>
                <span className={`min-w-0 flex-1 ${item.done ? "opacity-70" : ""}`}>
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={`truncate text-[15px] font-semibold tracking-[-0.015em] ${item.done ? "text-[#6b7280]" : "text-ink"}`}
                    >
                      {item.skill_name}
                    </span>
                    <span className="shrink-0">
                      <NoticeTag item={item} />
                    </span>
                  </span>
                  <span className={`mt-0.5 block line-clamp-2 text-[13px] leading-5 ${item.done ? "text-[#9ca3af]" : "text-[#52525b]"}`}>
                    {item.body}
                  </span>
                </span>
                <span className="hidden shrink-0 text-right sm:block">
                  <span className="block text-[12px] text-faint">{formatWhen(item.created_at)}</span>
                  {!item.done && (
                    <span className="mt-1 inline-flex items-center gap-1 text-[13px] font-semibold text-[#6b38fb] group-hover:text-[#5529e0]">
                      Open
                      <span aria-hidden className="transition group-hover:translate-x-0.5">
                        →
                      </span>
                    </span>
                  )}
                </span>
            </>
          );
          return (
            <li key={item.id}>
              {item.done ? (
                <div className={rowClass} aria-disabled="true">
                  {content}
                </div>
              ) : (
                <button type="button" onClick={() => onOpen(item)} className={rowClass}>
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <nav className="mt-4 flex items-center justify-between gap-3" aria-label="Notification pages">
        <p className="text-[12px] text-muted">
          {start + 1}–{Math.min(start + PAGE_SIZE, items.length)} of {items.length}
        </p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={current === 0}
            onClick={() => onPage(current - 1)}
          >
            Previous
          </button>
          {Array.from({ length: pageCount }, (_, index) => (
            <button
              key={index}
              type="button"
              aria-current={index === current ? "page" : undefined}
              className={`grid h-8 min-w-8 place-items-center rounded-full px-2 text-[12px] font-semibold ${
                index === current ? "bg-[#111] text-white" : "text-[#374151] hover:bg-[#f3f4f6]"
              }`}
              onClick={() => onPage(index)}
            >
              {index + 1}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={current >= pageCount - 1}
            onClick={() => onPage(current + 1)}
          >
            Next
          </button>
        </div>
      </nav>
    </>
  );
}
