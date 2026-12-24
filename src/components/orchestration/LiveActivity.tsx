"use client";

import { useEffect, useRef, useState } from "react";
import { logLine, type LiveState, type LogEntry, type SectionLive } from "./live";
import type { SectionView } from "./viewModel";

// The live parts of "How it's built": the run's status line, a section's status badge and the activity log.

export const LOG_SHOWN = 8;
// The log is announced at most this often, so a fast run does not flood a screen reader.
export const LOG_THROTTLE_MS = 1500;

// `value`, changing at most once per `ms`, always ending on the latest. `value` must keep its identity while it
// is unchanged (the reducer's log array does).
export function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now());
    const timer = window.setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return shown;
}

const SECTION_TONES: Record<SectionLive["state"], string> = {
  waiting: "border-hairline bg-chrome text-muted",
  writing: "border-[#d9ccff] bg-[#f3eeff] text-[#5529e0]",
  done: "border-[#b7e4c7] bg-[#ecfdf3] text-status-filled",
  failed: "border-[#f5c2bd] bg-[#fdecea] text-status-author",
};

// `section` is undefined for a section this document's generations have not named; it reads as waiting does.
export function LiveBadge({ section, label }: { section?: SectionLive; label: string }) {
  const tone = !section
    ? SECTION_TONES.waiting
    : section.state === "done" && section.status !== "FILLED_CITED"
      ? "border-[#f5d0a9] bg-[#fff6ec] text-status-validation"
      : SECTION_TONES[section.state];
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-[1px] font-mono text-[10.5px] ${tone}`}>
      Status: {label}
    </span>
  );
}

// The last LOG_SHOWN events in the order they arrived, in a polite live region that changes at most once per
// LOG_THROTTLE_MS.
export function ActivityLog({ log, sections = [] }: { log: LogEntry[]; sections?: SectionView[] }) {
  const shown = useThrottled(log, LOG_THROTTLE_MS);
  const byId = new Map(sections.map((section) => [section.id, section]));
  const entries = shown.slice(-LOG_SHOWN);
  return (
    <section aria-labelledby="orch-activity" className="rounded-xl border border-hairline bg-white p-4">
      <h3 id="orch-activity" className="text-[14px] font-semibold text-ink">
        Activity
      </h3>
      <ol role="log" aria-live="polite" aria-relevant="additions" className="mt-2 flex flex-col gap-1 font-mono text-[11.5px] leading-5 text-ink">
        {entries.length ? (
          entries.map((entry) => <li key={entry.key}>{logLine(entry, byId)}</li>)
        ) : (
          <li className="text-muted">No activity from the document agents yet.</li>
        )}
      </ol>
    </section>
  );
}

const RUN_WORDS: Record<LiveState["status"], string> = {
  idle: "Not running",
  running: "Running",
  done: "Done",
  stopped: "Stopped",
};

export function runWords(status: LiveState["status"]): string {
  return RUN_WORDS[status];
}
