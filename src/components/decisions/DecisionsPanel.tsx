"use client";

import { useEffect, useState } from "react";
import { pendingAfterRedraft, type DecisionsView } from "@/lib/decisions";
import type { ParsedReply } from "@/lib/decisionReply";
import { getDecisions, postDecisions, type AppliedDecisionsResponse, type DecisionAnswerBody } from "@/lib/client/decisions";
import { DecisionItem, type Choice } from "./DecisionItem";
import { ReplyBox } from "./ReplyBox";

// "Decisions for you (N)": the sections the draft left for the author, each numbered with its reason, evidence
// and options, answered in the list or by a numbered reply. After applying, it offers "Redraft N sections" with
// the route's regenerate list. Renders nothing when the draft leaves nothing. `refreshKey` changes when the units
// do, so a redraft reloads the decisions.
export function DecisionsPanel({
  docId,
  refreshKey,
  disabled,
  canDecide,
  onRedraft,
}: {
  docId: string;
  refreshKey?: string;
  disabled?: boolean;
  // Whether the signed-in person may change a section; the decisions for the others are left out.
  canDecide?: (sectionId: string) => boolean;
  // Resolves true when the redraft finished; on failure the pending list stays so the author can ask again.
  onRedraft: (sectionIds: string[]) => Promise<boolean>;
}) {
  const [view, setView] = useState<DecisionsView | null>(null);
  const [open, setOpen] = useState(true);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [redraft, setRedraft] = useState<string[]>([]);
  const [result, setResult] = useState<AppliedDecisionsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getDecisions(docId)
      .then((loaded) => {
        if (alive) setView(loaded);
      })
      .catch(() => {
        // non-fatal: the panel stays hidden
      });
    return () => {
      alive = false;
    };
  }, [docId, refreshKey]);

  const decisions = (view?.decisions ?? []).filter((decision) => !canDecide || canDecide(decision.sectionId));
  if (!decisions.length) return null;
  const openCount = decisions.filter((decision) => decision.open).length;

  async function apply(answers: DecisionAnswerBody[]) {
    if (busy || !answers.length) return;
    setBusy(true);
    setError(null);
    try {
      const applied = await postDecisions(docId, answers);
      setView(applied.decisions);
      setResult(applied);
      setChoices({});
      // Applies not yet redrafted add up.
      setRedraft((prev) => [...new Set([...prev, ...applied.regenerate])]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const chosen: DecisionAnswerBody[] = Object.entries(choices).flatMap(([number, choice]) => {
    const decision = decisions.find((item) => item.number === Number(number));
    if (!decision) return [];
    const needsValue = decision.options.find((option) => option.id === choice.option)?.needsValue;
    if (needsValue && !choice.value.trim()) return [];
    return [{ number: decision.number, sectionId: decision.sectionId, option: choice.option, ...(needsValue ? { value: choice.value } : {}) }];
  });

  const fromReply = (parsed: ParsedReply) =>
    void apply(parsed.read.map((answer) => ({ number: answer.number, sectionId: answer.sectionId, option: answer.option, ...(answer.value !== undefined ? { value: answer.value } : {}) })));

  return (
    <section className="mb-6 rounded-lg border border-hairline bg-surface px-4 py-3" aria-label="Decisions for you">
      <div className="flex items-center justify-between gap-3">
        <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          Decisions for you ({openCount})
        </button>
        {redraft.length > 0 && (
          <button
            type="button"
            className="btn btn-ai btn-sm"
            disabled={disabled}
            onClick={() => {
              const requested = redraft;
              void onRedraft(requested)
                .catch(() => false)
                .then((succeeded) => setRedraft((prev) => pendingAfterRedraft(prev, requested, succeeded)));
            }}
          >
            Redraft {redraft.length} section{redraft.length === 1 ? "" : "s"}
          </button>
        )}
      </div>
      {error && (
        <p className="mt-2 text-[12.5px] text-status-author" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-2 text-[12.5px]" role="status">
          {result.applied.length > 0 && <p>Applied: {result.applied.map((item) => `${item.number} → ${item.label}`).join("; ")}.</p>}
          {result.unread.length > 0 && (
            <p>
              Not applied: {result.unread.map((item) => `${item.number ?? item.sectionId ?? "?"} (${item.message})`).join("; ")}
            </p>
          )}
        </div>
      )}
      {open && (
        <div className="mt-3">
          <p className="mb-3 text-[12px] text-muted">
            Nothing here is decided for you, and nothing here approves a section. A section you mark not applicable stays with you until a
            reviewer acts on it.
          </p>
          <ol className="list-none p-0">
            {decisions.map((decision) => (
              <DecisionItem
                key={decision.key}
                decision={decision}
                choice={choices[decision.number]}
                disabled={busy || disabled}
                onChoose={(choice) =>
                  setChoices((prev) => {
                    const next = { ...prev };
                    if (choice) next[decision.number] = choice;
                    else delete next[decision.number];
                    return next;
                  })
                }
              />
            ))}
          </ol>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || disabled || !chosen.length} onClick={() => void apply(chosen)}>
            Apply ({chosen.length})
          </button>
          <ReplyBox decisions={decisions} disabled={busy || disabled} onApply={fromReply} />
        </div>
      )}
    </section>
  );
}
