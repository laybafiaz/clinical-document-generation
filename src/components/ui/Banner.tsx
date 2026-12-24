import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Tone } from "./classes";

// The style guide's banner: a round mark in the tone's colour, the kind of message as an uppercase label, then
// the message. The caller says whether it is an alert (an error the reader must see) or a polite status.

const BANNER: Record<Tone, { box: string; mark: string; text: string; glyph: string }> = {
  success: {
    box: "border-status-success/20 bg-status-success-bg",
    mark: "bg-status-success",
    text: "text-status-success-text",
    glyph: "✓",
  },
  warning: {
    box: "border-status-warning/20 bg-status-warning-bg",
    mark: "bg-status-warning",
    text: "text-status-warning-text",
    glyph: "!",
  },
  error: {
    box: "border-status-error/20 bg-status-error-bg",
    mark: "bg-status-error",
    text: "text-status-error-text",
    glyph: "✕",
  },
  info: {
    box: "border-status-info/20 bg-status-info-bg",
    mark: "bg-status-info",
    text: "text-status-info-text",
    glyph: "i",
  },
};

export function Banner({
  tone,
  label,
  role,
  className,
  children,
}: {
  tone: Tone;
  label: string;
  role?: "alert" | "status";
  className?: string;
  children: ReactNode;
}) {
  const look = BANNER[tone];
  return (
    <div role={role} className={cn("flex items-start gap-2.5 rounded-lg border px-4 py-3", look.box, className)}>
      <span
        aria-hidden="true"
        className={cn(
          "mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full text-10 font-bold text-text-inverse",
          look.mark,
        )}
      >
        {look.glyph}
      </span>
      <p className={cn("m-0 min-w-0 text-13 leading-normal [overflow-wrap:anywhere]", look.text)}>
        <span className="mr-1.5 text-11 font-bold uppercase tracking-[0.05em]">{label}</span>
        {children}
      </p>
    </div>
  );
}
