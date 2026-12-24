"use client";

import { useState, type ReactNode } from "react";
import { parseVerdict, type VerdictOutcome } from "@/lib/skillOptimize";

const OUTCOMES: {
  id: VerdictOutcome;
  label: string;
  detail: string;
  selected: string;
  icon: string;
  mark: ReactNode;
}[] = [
  {
    id: "passed",
    label: "Passed",
    detail: "The documents are ones you would accept. The skill is ready to go forward.",
    selected: "border-[#9ccfb2] bg-[#eef6f1]",
    icon: "bg-[#e1f0e7] text-[#2e6b4f]",
    mark: <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  {
    id: "revisions",
    label: "Needs Revisions",
    detail: "The creator should change the skill before it goes forward. Say what to fix.",
    selected: "border-[#e5c77f] bg-[#fbf5e7]",
    icon: "bg-[#f6ead0] text-[#8a5d12]",
    mark: (
      <>
        <path d="M12 7v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="12" cy="17" r="1.2" fill="currentColor" />
      </>
    ),
  },
];

function OutcomeIcon({ outcome }: { outcome: VerdictOutcome }) {
  const option = OUTCOMES.find((item) => item.id === outcome) ?? OUTCOMES[0];
  return (
    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${option.icon}`} aria-hidden>
      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none">
        {option.mark}
      </svg>
    </span>
  );
}

/** A tester's outcome as a small tag, for the creator's and reviewer's lists. */
export function VerdictBadge({ verdict }: { verdict?: string | null }) {
  const { outcome } = parseVerdict(verdict);
  if (!outcome) return null;
  const passed = outcome === "passed";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-px text-[11px] font-medium ${
        passed ? "border-[#d3e8dc] bg-[#eef6f1] text-[#2e6b4f]" : "border-[#efdfb8] bg-[#fbf5e7] text-[#8a5d12]"
      }`}
    >
      {passed ? "Passed" : "Needs revisions"}
    </span>
  );
}

/** The SME's single decision at the end of a test: passed or needs revisions, with a note for the creator. */
export function SkillTestOutcome({
  owner,
  editable,
  busy,
  onSubmit,
}: {
  owner: string;
  editable: boolean;
  busy: boolean;
  onSubmit: (outcome: VerdictOutcome, note: string) => Promise<void>;
}) {
  const [outcome, setOutcome] = useState<VerdictOutcome | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const needsNote = outcome === "revisions";
  const ready = Boolean(outcome) && (!needsNote || Boolean(note.trim()));

  async function submit() {
    if (!outcome || !ready || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(outcome, note);
    } catch {
      setSubmitting(false);
    }
  }

  return (
    <section className="surface-card px-5 py-5">
      <h2 className="card-title">Finish testing</h2>
      <p className="mt-1 text-[13px] leading-6 text-muted">
        {editable
          ? `Choose an outcome. Submitting ends your test, tells ${owner}, and takes you back to your home page.`
          : "Testing is closed for this skill."}
      </p>

      {editable && (
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div role="radiogroup" aria-label="Test outcome" className="grid gap-3 sm:grid-cols-2">
            {OUTCOMES.map((option) => {
              const on = outcome === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={submitting}
                  onClick={() => setOutcome(option.id)}
                  className={`flex items-start gap-3 rounded-xl border px-4 py-3.5 text-left transition-colors ${
                    on ? option.selected : "border-hairline bg-white hover:border-[#d4d4d8]"
                  }`}
                >
                  <OutcomeIcon outcome={option.id} />
                  <span className="min-w-0">
                    <span className="block text-[14px] font-semibold text-ink">{option.label}</span>
                    <span className="mt-0.5 block text-[12px] leading-5 text-[#52525b]">{option.detail}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {outcome && (
            <label className="grid gap-1 text-[12px] font-medium text-muted">
              {needsNote ? "What should change?" : "Notes for the creator (optional)"}
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                readOnly={submitting}
                rows={3}
                placeholder={
                  needsNote
                    ? "The dose table is missing the renal adjustment, and page 2 repeats the summary."
                    : "Clear and complete. The dose table matched the source."
                }
                className="max-h-40 resize-y rounded-lg border border-hairline bg-white px-3 py-2 text-[13px] font-normal text-[#111] outline-none focus:border-[#c4b5fd]"
              />
            </label>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              className="btn btn-primary inline-flex items-center gap-2"
              disabled={busy || submitting || !ready}
            >
              {submitting ? (
                <>
                  <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/35 border-t-white" aria-hidden />
                  Submitting…
                </>
              ) : outcome ? (
                `Submit: ${outcome === "passed" ? "Passed" : "Needs Revisions"}`
              ) : (
                "Choose an Outcome"
              )}
            </button>
            {needsNote && !note.trim() && <span className="text-[12px] text-muted">Add what should change to submit.</span>}
          </div>
        </form>
      )}
    </section>
  );
}
