"use client";

import { backend, type AppNotification, type NotificationTone } from "@/lib/client/backend";

export const NOTIFICATION_PREVIEW = 4;

// Fired after the inbox page changes read state, so the bell refreshes at once.
export const NOTIFICATIONS_CHANGED = "docgen:notifications-changed";

export function announceNotificationsChanged(): void {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
}

export function receivesNotifications(persona?: string | null): boolean {
  return Boolean(persona);
}

// Muted status colours: readable on white, never alarm-red or flag-green.
export const TONE_STYLE: Record<NotificationTone, { tile: string; chip: string; dot: string }> = {
  success: {
    tile: "bg-[#eef6f1] text-[#2e6b4f]",
    chip: "border-[#d3e8dc] bg-[#eef6f1] text-[#2e6b4f]",
    dot: "bg-[#4f9a76]",
  },
  warning: {
    tile: "bg-[#fbf5e7] text-[#8a5d12]",
    chip: "border-[#efdfb8] bg-[#fbf5e7] text-[#8a5d12]",
    dot: "bg-[#c9962f]",
  },
  danger: {
    tile: "bg-[#fbf0ef] text-[#9a3d3a]",
    chip: "border-[#efd2cf] bg-[#fbf0ef] text-[#9a3d3a]",
    dot: "bg-[#c2615b]",
  },
  info: {
    tile: "bg-[#f3f4f6] text-[#4b5563]",
    chip: "border-[#e5e7eb] bg-[#f3f4f6] text-[#4b5563]",
    dot: "bg-[#8b8f98]",
  },
};

export function toneOf(item: AppNotification): (typeof TONE_STYLE)[NotificationTone] {
  if (item.done) return TONE_STYLE.info;
  return TONE_STYLE[item.tone ?? "info"] ?? TONE_STYLE.info;
}

/** Waiting on someone: shown in colour and counted. Done: greyed, with the stage it has reached. */
export function isPending(item: AppNotification): boolean {
  return !item.read && !item.done;
}

export function NoticeTag({ item }: { item: AppNotification }) {
  const tone = toneOf(item);
  if (item.done) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#e5e7eb] bg-[#f3f4f6] px-2 py-px text-[11px] font-medium text-[#6b7280]">
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" aria-hidden>
          <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {item.stage || "Done"}
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-px text-[11px] font-medium ${tone.chip}`}>
      {item.title}
    </span>
  );
}

const EMPTY_HINT: Record<string, string> = {
  "document-creator": "When a new skill is published, or someone asks you to test one, it will show up here.",
  "skills-creator": "When a skill you own is reviewed, tested or commented on, it will show up here.",
  "skill-creator": "When a skill you own is reviewed, tested or commented on, it will show up here.",
  "business-admin": "When a creator submits a skill for publication after MVP review, it will show up here.",
  administrator: "When someone signs in for the first time and needs a role, it will show up here.",
};

export function emptyHint(persona?: string | null): string {
  return EMPTY_HINT[persona ?? ""] ?? "Updates meant for you will show up here.";
}

export function unreadSummary(unread: number): string {
  if (unread === 0) return "You're caught up";
  return unread === 1 ? "1 unread notification" : `${unread} unread notifications`;
}

export function noticeHref(item: AppNotification): string {
  if (item.href.startsWith("/") && !item.href.startsWith("//")) return item.href;
  return item.skill_id ? `/skills/${item.skill_id}` : "/";
}

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Today 14:05", "Yesterday 16:05" or "29 Sep, 14:05" in the viewer's time zone; `fallback` when there is no timestamp. */
export function formatClock(iso: string | undefined, fallback = ""): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return fallback;
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayDiff = Math.round((startOfToday.getTime() - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (dayDiff === 0) return `Today ${time}`;
  if (dayDiff === 1) return `Yesterday ${time}`;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
}

export function skillInitials(name: string): string {
  // Letters only: "QA 0930 Adverse Event Digest" reads "QA", not "Q0".
  const words = name.trim().split(/\s+/).map((part) => part.replace(/[^\p{L}]/gu, "")).filter(Boolean);
  if (words.length === 0) return "SK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export async function openSkillNotification(
  item: AppNotification,
  go: (href: string) => void
): Promise<void> {
  if (!item.read) {
    try {
      await backend.markNotificationRead(item.id);
    } catch {
      // The target still opens. The list refreshes on the next poll.
    }
  }
  go(noticeHref(item));
}
