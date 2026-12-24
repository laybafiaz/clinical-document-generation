"use client";

import { useEffect, useState } from "react";
import { backend, type SkillDetail } from "@/lib/client/backend";
import { DEFAULT_DOCUMENT_MODEL } from "@/lib/chat-models";
import { publicationBlocker } from "@/lib/skillOptimize";
import { toast } from "@/lib/client/toast";
import { ButtonSpinner, GeneratingNotice, modelLabel } from "@/components/SkillDocumentReview";

function excerpt(output: string): string {
  const flat = output
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, "")
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > 220 ? `${flat.slice(0, 219).trimEnd()}…` : flat;
}

/**
 * The creator's request to the Business Administrator: pick the test document that
 * goes with it, or generate a new one here, then submit the skill for review.
 */
export function PublicationRequest({
  skillId,
  skill: given,
  onClose,
  onSubmitted,
  onGenerated,
}: {
  skillId: string;
  skill?: SkillDetail | null;
  onClose: () => void;
  onSubmitted: (skill: SkillDetail) => void;
  onGenerated?: (skill: SkillDetail) => void;
}) {
  const [skill, setSkill] = useState<SkillDetail | null>(given ?? null);
  const [chosen, setChosen] = useState("");
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = generating || submitting;

  useEffect(() => {
    if (given) return;
    let alive = true;
    backend
      .getSkill(skillId)
      .then((row) => {
        if (alive) setSkill(row);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [skillId, given]);

  useEffect(() => {
    if (!generating) return;
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);

  const documents = [...(skill?.iterations ?? [])].map((item, index) => ({ ...item, number: index + 1 })).reverse();
  const selected = chosen || documents[0]?.id || "";
  const blocker = skill ? publicationBlocker(skill) : null;

  function close() {
    if (!busy) onClose();
  }

  async function generate() {
    if (!skill || busy) return;
    setError(null);
    setElapsed(0);
    setGenerating(true);
    try {
      const next = await backend.runSkillIteration(skill.id, { model: DEFAULT_DOCUMENT_MODEL });
      setSkill(next);
      setChosen(next.iterations?.[next.iterations.length - 1]?.id ?? "");
      onGenerated?.(next);
      toast.success(`Document ${next.iterations?.length || 1} is ready and selected`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  }

  async function submit() {
    if (!skill || !selected || busy || blocker) return;
    setError(null);
    setSubmitting(true);
    try {
      onSubmitted(await backend.submitSkillForPublication(skill.id, selected));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="modal flex h-[min(82vh,660px)] max-h-[82vh] max-w-[560px] flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="publication-request-title"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-hairline px-6 py-4">
          <div className="min-w-0">
            <p className="eyebrow">Business Administrator review</p>
            <h2 id="publication-request-title" className="mt-1 text-[18px] font-semibold tracking-[-0.02em] text-[#111]">
              Submit for Review
            </h2>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              Choose the test document the Business Administrator reads with your request
              {skill?.name ? ` for ${skill.name}` : ""}, or generate a new one.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={close}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-hairline text-[#3f3f46] hover:bg-[#f4f4f5] disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 px-6 pt-4">
          <p className="text-[11px] font-medium uppercase tracking-[0.04em] text-muted">
            Test documents{documents.length ? ` · ${documents.length}` : ""}
          </p>
          <button
            type="button"
            className="btn btn-ai btn-sm inline-flex items-center gap-2"
            disabled={!skill || busy}
            aria-busy={generating}
            onClick={() => void generate()}
          >
            {generating ? (
              <>
                <ButtonSpinner />
                Generating… {elapsed}s
              </>
            ) : (
              "Generate New Document"
            )}
          </button>
        </div>
        {generating && (
          <div className="mt-3 shrink-0">
            <GeneratingNotice model={modelLabel(DEFAULT_DOCUMENT_MODEL)} elapsed={elapsed} />
          </div>
        )}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-6 pb-3">
          {skill === null && !error ? (
            <p className="py-6 text-[13px] text-muted">Loading test documents…</p>
          ) : documents.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#e4e4e7] px-4 py-6 text-center text-[13px] leading-6 text-muted">
              No test documents yet. Generate one to attach it to your request.
            </p>
          ) : (
            <ul className="grid gap-2">
              {documents.map((item) => {
                const on = item.id === selected;
                return (
                  <li key={item.id}>
                    <label
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 ${on ? "border-[#ddd6fe] bg-[#f6f3ff]" : "border-hairline bg-white hover:border-[#d4d4d8]"}`}
                    >
                      <input
                        type="radio"
                        name="publication-document"
                        checked={on}
                        disabled={busy}
                        onChange={() => setChosen(item.id)}
                        className="mt-1 h-4 w-4 accent-[#6b38fb]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-[#111]">Document {item.number}</span>
                          {item.id === documents[0].id && (
                            <span className="rounded-full bg-[#f4f4f5] px-2 py-0.5 text-[10.5px] font-medium text-[#3f3f46]">Latest</span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-muted">
                          {item.created_at}
                          {item.model ? ` · ${modelLabel(item.model)}` : ""}
                          {item.generated_by ? ` · SME test by ${item.generated_by}` : ""}
                        </span>
                        {item.output && (
                          <span className="mt-1.5 line-clamp-2 block text-[12px] leading-5 text-[#52525b]">{excerpt(item.output)}</span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {(error || blocker) && (
          <p className="shrink-0 px-6 pb-2 text-[13px] text-[#9a3d3a]">{error ?? blocker}</p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-hairline px-6 py-3">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary inline-flex items-center gap-2"
            disabled={busy || !selected || Boolean(blocker)}
            onClick={() => void submit()}
          >
            {submitting ? (
              <>
                <ButtonSpinner />
                Submitting…
              </>
            ) : (
              "Submit for Review"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
