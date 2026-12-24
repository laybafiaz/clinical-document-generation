"use client";

import { useEffect, useState } from "react";
import { progressLine, type QuestionsView } from "@/lib/questions";
import { getQuestions, putAnswers } from "@/lib/client/questions";
import { QuestionField } from "./QuestionField";
import { QuestionsSummary } from "./QuestionsSummary";
import { allItems, changeFrom, draftKey, draftsFrom, type Drafts } from "./answerDrafts";

// The author's answers after generation: shown collapsed, editable on demand. A save that changes what the agents
// see offers "Regenerate affected sections (N)" with the sections the change touches (the route's
// affectedSections). Renders nothing for a skill that asks nothing.
export function AnswersPanel({
  docId,
  disabled,
  readOnly,
  onRegenerate,
}: {
  docId: string;
  disabled?: boolean;
  // Only the document's owner changes its answers; anyone else reads them.
  readOnly?: boolean;
  onRegenerate: (sectionIds: string[]) => void;
}) {
  const [view, setView] = useState<QuestionsView | null>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [affected, setAffected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getQuestions(docId)
      .then((loaded) => {
        if (alive) setView(loaded);
      })
      .catch(() => {
        // non-fatal: the panel stays hidden
      });
    return () => {
      alive = false;
    };
  }, [docId]);

  if (!view || view.total === 0) return null;
  const items = allItems(view);
  const change = changeFrom(items, drafts);
  const changed = Object.keys(change.answers ?? {}).length + Object.keys(change.structuring ?? {}).length > 0;

  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await putAnswers(docId, change);
      setView(saved);
      // Saves not yet regenerated add up.
      setAffected((prev) => [...new Set([...prev, ...saved.affectedSections])]);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-hairline bg-surface px-4 py-3" aria-label="Answers">
      <div className="flex items-center justify-between gap-3">
        <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          Answers · {progressLine(view)}
        </button>
        {affected.length > 0 && (
          <button
            type="button"
            className="btn btn-ai btn-sm"
            disabled={disabled}
            onClick={() => {
              onRegenerate(affected);
              setAffected([]);
            }}
          >
            Regenerate affected sections ({affected.length})
          </button>
        )}
      </div>
      {error && (
        <p className="mt-2 text-[12.5px] text-status-author" role="alert">
          {error}
        </p>
      )}
      {open && !editing && (
        <div className="mt-3">
          <QuestionsSummary view={view} />
          {readOnly ? (
            <p className="text-[12px] text-muted">Only the document&apos;s author can change these answers.</p>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={disabled}
              onClick={() => {
                setDrafts(draftsFrom(items));
                setEditing(true);
              }}
            >
              Edit
            </button>
          )}
        </div>
      )}
      {open && editing && !readOnly && (
        <div className="mt-3">
          {items.map((item) => (
            <QuestionField
              key={draftKey(item)}
              item={item}
              value={drafts[draftKey(item)] ?? ""}
              disabled={busy}
              onChange={(value) => setDrafts((prev) => ({ ...prev, [draftKey(item)]: value }))}
            />
          ))}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !changed} onClick={() => void save()}>
              Save
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
