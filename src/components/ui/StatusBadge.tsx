import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Tone } from "./classes";

// A status as the style guide draws it: the tone's background and text pair, 11px uppercase, fully rounded.
// A status always comes as a pair, never a text colour on its own.

const BADGE: Record<Tone, string> = {
  success: "bg-status-success-bg text-status-success-text",
  warning: "bg-status-warning-bg text-status-warning-text",
  error: "bg-status-error-bg text-status-error-text",
  info: "bg-status-info-bg text-status-info-text",
};

export function StatusBadge({
  tone,
  title,
  className,
  children,
}: {
  tone: Tone;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex whitespace-nowrap items-center rounded-full px-2 py-0.5 text-11 font-semibold uppercase leading-4 tracking-[0.02em]",
        BADGE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
