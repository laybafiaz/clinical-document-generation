"use client";

import { useState } from "react";
import { needsAsking, progressLine, type AnswerChange, type QuestionsView } from "@/lib/questions";
import { putAnswers } from "@/lib/client/questions";
import { QuestionField } from "./QuestionField";
import { QuestionsSummary } from "./QuestionsSummary";
import { allItems, changeFrom, draftKey, draftsAfterSave, draftsFrom, skipChange, type Drafts } from "./answerDrafts";

const isEmpty = (change: AnswerChange) =>
  !Object.keys(change.answers ?? {}).length &&
  !Object.keys(change.structuring ?? {}).length &&
  !(change.skipped ?? []).length &&
  !(change.skippedStructuring ?? []).length;

// What the skill asks before the first generation, one or two questions at a time, each with its reason. The
// author answers (Save & continue) or skips each; when nothing is left to ask, a summary shows with Edit, and
// Generate. "Generate without these" generates at any point: whatever is unanswered comes back NEEDS_AUTHOR.
export function QuestionsPanel({
  docId,
  initialView,
  onGenerate,
}: {
  docId: string;
  initialView: QuestionsView;
  onGenerate: () => void;
}) {
  const [view, setView] = useState(initialView);
  const [drafts, setDrafts] = useState<Drafts>(() => draftsFrom(allItems(initialView)));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const asking = needsAsking(view) && !editing;
  const shown = editing ? allItems(view) : view.next;
  const change = changeFrom(shown, drafts);

  async function save(next: AnswerChange) {
    if (busy || isEmpty(next)) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await putAnswers(docId, next);
      setView(saved);
      setDrafts((prev) => draftsAfterSave(prev, saved));
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface-card mx-auto max-w-[640px] px-6 py-6" aria-labelledby="questions-title">
      <p className="eyebrow">Before generating</p>
      <h2 id="questions-title" className="mb-1 text-[18px] font-semibold">
        What this document needs from you
      </h2>
      <p className="mb-4 text-[12.5px] text-muted" aria-live="polite">
        {progressLine(view)}
      </p>
      {error && (
        <p className="mb-4 rounded-lg bg-[#fdecea] px-3 py-2 text-[13px] text-status-author" role="alert">
          {error}
        </p>
      )}

      {asking || editing ? (
        <>
          {shown.map((item) => (
            <QuestionField
              key={draftKey(item)}
              item={item}
              value={drafts[draftKey(item)] ?? ""}
              disabled={busy}
              onChange={(value) => setDrafts((prev) => ({ ...prev, [draftKey(item)]: value }))}
              onSkip={editing ? undefined : () => void save(skipChange(item))}
            />
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={busy || isEmpty(change)} onClick={() => void save(change)}>
              {editing ? "Save" : "Save & continue"}
            </button>
            {editing ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={onGenerate}>
                Generate without these
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <QuestionsSummary view={view} />
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ai" disabled={busy} onClick={onGenerate}>
              Generate document
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          </div>
        </>
      )}
    </section>
  );
}

