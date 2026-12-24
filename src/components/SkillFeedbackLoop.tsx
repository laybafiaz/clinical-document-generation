"use client";

import { useEffect, useState } from "react";
import { AppAlert } from "@/components/AppAlert";
import { SkillConfirmDialog } from "@/components/SkillConfirmDialog";
import { ButtonSpinner } from "@/components/SkillDocumentReview";
import { VerdictBadge } from "@/components/SkillTestOutcome";
import {
  backend,
  type FeedbackRevision,
  type SkillDetail,
  type SkillFeedbackItem,
  type SkillFeedbackView,
  type SkillTestRunOptions,
} from "@/lib/client/backend";
import { noticeFromError, type AppNotice } from "@/lib/client/errors";
import { toast } from "@/lib/client/toast";
import {
  FEEDBACK_FILTERS,
  canChangeState,
  commentPlace,
  feedbackStateLabel,
  fieldLabel,
  filterCounts,
  matchesFilter,
  pendingRevision,
  rerunSettings,
  revisionDocuments,
  sectionHeadings,
  sectionLabel,
  type FeedbackFilter,
  type FeedbackState,
} from "@/lib/skillFeedback";
import { versionLabel } from "@/lib/skillOptimize";

// Past this many changed lines, the change view shows the first ones until the creator asks for the rest.
const LINES_SHOWN = 40;

type Working = "incorporate" | "accept" | "discard" | `comment:${string}` | null;

// The MVP feedback loop (DF-406): every tester comment in one list, the creator choosing which to act on, the
// Skill Builder revising the skill from them, and the creator accepting or discarding that revision.
export function SkillFeedbackLoop({
  skill,
  busy,
  onWorking,
  onSkillChanged,
  onRerun,
  onCompare,
}: {
  skill: SkillDetail;
  busy: boolean;
  onWorking: (working: boolean) => void;
  // The revision changes the skill's definition, version and chat, so the studio reloads the skill after each step.
  onSkillChanged: () => Promise<void>;
  onRerun: (model?: string, options?: SkillTestRunOptions) => Promise<void>;
  onCompare: (leftId: string, rightId: string) => void;
}) {
  const [view, setView] = useState<SkillFeedbackView | null>(null);
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const [filter, setFilter] = useState<FeedbackFilter>("open");
  const [direction, setDirection] = useState("");
  const [working, setWorking] = useState<Working>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState<FeedbackRevision | null>(null);
  const [allLines, setAllLines] = useState(false);

  // A new tester comment or a new version shows up without leaving the tab.
  const commentCount = skill.comments?.length ?? 0;
  useEffect(() => {
    let alive = true;
    backend
      .skillFeedback(skill.id)
      .then((next) => {
        if (alive) setView(next);
      })
      .catch((err) => {
        if (alive) setNotice(noticeFromError(err, "actions"));
      });
    return () => {
      alive = false;
    };
  }, [skill.id, skill.version, commentCount]);

  useEffect(() => {
    if (working !== "incorporate") return;
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => {
      window.clearInterval(timer);
      setElapsed(0);
    };
  }, [working]);

  const published = skill.status === "published";
  const items = view?.comments ?? [];
  const revisions = view?.revisions ?? [];
  const pending = pendingRevision(revisions);
  const decided = revisions.filter((item) => item.status !== "pending").reverse();
  const selected = items.filter((item) => item.feedback === "selected" && canChangeState(item, pending));
  const counts = filterCounts(items);
  const shown = items.filter((item) => matchesFilter(item, filter));
  const locked = busy || working !== null;
  const iterations = skill.iterations ?? [];
  const headings = sectionHeadings(skill.skill_markdown ?? "");

  async function act(step: Exclude<Working, null>, run: () => Promise<SkillFeedbackView>, changesSkill: boolean): Promise<boolean> {
    setWorking(step);
    onWorking(true);
    setNotice(null);
    try {
      setView(await run());
      if (changesSkill) await onSkillChanged();
      return true;
    } catch (err) {
      setNotice(noticeFromError(err, "actions"));
      return false;
    } finally {
      setWorking(null);
      onWorking(false);
    }
  }

  function setState(item: SkillFeedbackItem, state: Exclude<FeedbackState, "applied">) {
    void act(`comment:${item.id}`, () => backend.setSkillFeedbackState(skill.id, item.id, state), false);
  }

  async function incorporate() {
    const count = selected.length;
    const ok = await act("incorporate", () => backend.incorporateSkillFeedback(skill.id, direction.trim()), true);
    if (!ok) return;
    setDirection("");
    setAllLines(false);
    toast.success(`Skill revised from ${count} comment${count === 1 ? "" : "s"}. Re-run it to check the change.`);
  }

  async function decide(revision: FeedbackRevision, decision: "accept" | "discard") {
    const ok = await act(decision, () => backend.decideSkillFeedbackRevision(skill.id, revision.id, decision), true);
    setConfirmDiscard(null);
    if (!ok) return;
    toast.success(decision === "accept" ? "Revision accepted · comments marked incorporated" : "Revision discarded · the skill is back as it was");
  }

  if (!view) {
    return (
      <section className="surface-card px-5 py-4">
        <h2 className="card-title">Incorporate tester feedback</h2>
        {notice ? (
          <div className="mt-3">
            <AppAlert notice={notice} onDismiss={() => setNotice(null)} />
          </div>
        ) : (
          <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
            <span className="spinner" aria-hidden /> Loading tester comments…
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="surface-card overflow-hidden" aria-labelledby="feedback-loop-title">
      <div className="px-5 py-4">
        <h2 id="feedback-loop-title" className="card-title">
          Incorporate tester feedback
        </h2>
        <p className="mt-1 text-[12px] text-muted">
          Choose the tester comments to act on. The Skill Builder revises the skill from them and saves a new version you can re-run before you
          accept or discard it.
        </p>
      </div>

      {notice && (
        <div className="border-t border-hairline px-5 py-3">
          <AppAlert notice={notice} onDismiss={() => setNotice(null)} />
        </div>
      )}

      {pending && (
        <RevisionCard
          revision={pending}
          headings={headings}
          documents={revisionDocuments(pending, revisions, iterations)}
          baseline={iterations.find((item) => item.id === pending.baseline_iteration_id)}
          allLines={allLines}
          onShowAll={() => setAllLines(true)}
          locked={locked}
          working={working}
          onRerun={onRerun}
          onCompare={onCompare}
          onAccept={() => void decide(pending, "accept")}
          onDiscard={() => setConfirmDiscard(pending)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-hairline px-5 py-2.5" role="tablist" aria-label="Filter comments">
        {FEEDBACK_FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={filter === item.id}
            onClick={() => setFilter(item.id)}
            className={`rounded-full px-3 py-1 text-[12px] font-medium ${filter === item.id ? "bg-[#111] text-white" : "bg-[#f4f4f5] text-[#3f3f46]"}`}
          >
            {item.label} · {counts[item.id]}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <p className="border-t border-hairline px-5 py-4 text-[13px] text-muted">No tester comments yet. They appear here as testers review the test documents.</p>
      ) : shown.length === 0 ? (
        <p className="border-t border-hairline px-5 py-4 text-[13px] text-muted">No comments in this list.</p>
      ) : (
        <ul className="border-t border-hairline">
          {shown.map((item) => (
            <CommentRow
              key={item.id}
              item={item}
              editable={!published && canChangeState(item, pending)}
              inPending={Boolean(pending?.comment_ids.includes(item.id))}
              locked={locked}
              working={working === `comment:${item.id}`}
              onSelect={(on) => setState(item, on ? "selected" : "new")}
              onDismiss={() => setState(item, "dismissed")}
              onRestore={() => setState(item, "new")}
            />
          ))}
        </ul>
      )}

      <div className="border-t border-hairline bg-[#fafafa] px-5 py-4">
        {published ? (
          <p className="text-[13px] text-muted">This skill is approved. Press Start new version to incorporate more feedback.</p>
        ) : pending ? (
          <p className="text-[13px] text-muted">Accept or discard the revision above before incorporating more feedback.</p>
        ) : (
          <>
            <label htmlFor="feedback-direction" className="text-[12px] font-medium text-ink">
              Direction for the Skill Builder <span className="font-normal text-muted">(optional)</span>
            </label>
            <textarea
              id="feedback-direction"
              value={direction}
              onChange={(event) => setDirection(event.target.value)}
              disabled={locked}
              rows={2}
              placeholder="For example: keep the table layout, and state every dose in mg."
              className="mt-1.5 w-full resize-y rounded-lg border border-hairline bg-white px-3 py-2 text-[13px] leading-5 text-[#111] outline-none focus:border-[#6b38fb]"
            />
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" className="btn btn-primary" disabled={locked || selected.length === 0} onClick={() => void incorporate()}>
                {working === "incorporate" && <ButtonSpinner />}
                Incorporate Feedback with Agent
              </button>
              <span className="text-[12px] text-muted">
                {selected.length === 0 ? "Select at least one comment." : `${selected.length} comment${selected.length === 1 ? "" : "s"} selected`}
              </span>
            </div>
            {working === "incorporate" && (
              <p role="status" aria-live="polite" className="mt-2 text-[12px] text-muted">
                The Skill Builder is revising the skill… {elapsed}s. This can take up to two minutes.
              </p>
            )}
          </>
        )}
      </div>

      {decided.length > 0 && (
        <div className="border-t border-hairline">
          <h3 className="px-5 pt-4 text-[12px] font-semibold text-ink">Earlier revisions</h3>
          <ul className="mt-2">
            {decided.map((revision) => {
              const documents = revisionDocuments(revision, revisions, iterations);
              return (
                <li key={revision.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline px-5 py-3 first:border-t-0">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${revision.status === "accepted" ? "bg-[#ecfdf3] text-[#027a48]" : "bg-[#f4f4f5] text-[#3f3f46]"}`}
                  >
                    {revision.status === "accepted" ? "Accepted" : "Discarded"}
                  </span>
                  <span className="text-[13px] text-[#111]">
                    {revision.comment_ids.length} comment{revision.comment_ids.length === 1 ? "" : "s"} · {versionLabel(revision.from_version)} →{" "}
                    {versionLabel(revision.to_version)}
                  </span>
                  <span className="text-[12px] text-muted">
                    {[revision.decided_by, whenLabel(revision.decided_at)].filter(Boolean).join(" · ")}
                  </span>
                  {documents.before && documents.after && (
                    <button
                      type="button"
                      className="ml-auto text-[12px] font-medium text-[#5b21b6] underline underline-offset-2"
                      onClick={() => onCompare(documents.before as string, documents.after as string)}
                    >
                      Compare documents
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {confirmDiscard && (
        <SkillConfirmDialog
          title="Discard this revision?"
          body={`The skill goes back to how it was at ${versionLabel(confirmDiscard.from_version)}. The comments stay selected so you can try again.`}
          confirmLabel="Discard revision"
          busy={working === "discard"}
          onCancel={() => setConfirmDiscard(null)}
          onConfirm={() => void decide(confirmDiscard, "discard")}
        />
      )}
    </section>
  );
}

function whenLabel(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "" : new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function CommentRow({
  item,
  editable,
  inPending,
  locked,
  working,
  onSelect,
  onDismiss,
  onRestore,
}: {
  item: SkillFeedbackItem;
  editable: boolean;
  inPending: boolean;
  locked: boolean;
  working: boolean;
  onSelect: (on: boolean) => void;
  onDismiss: () => void;
  onRestore: () => void;
}) {
  const dismissed = item.feedback === "dismissed";
  const tester = item.tester_name || item.tester_email;
  return (
    <li className={`flex gap-3 border-t border-hairline px-5 py-3 first:border-t-0 ${dismissed ? "opacity-60" : ""}`}>
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 shrink-0 accent-[#6b38fb]"
        checked={item.feedback === "selected" || item.feedback === "applied"}
        disabled={!editable || dismissed || locked}
        onChange={(event) => onSelect(event.target.checked)}
        aria-label={`Select the comment from ${tester}`}
      />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-medium text-[#111]">{tester}</span>
          <VerdictBadge verdict={item.tester_verdict} />
          <span className="text-[12px] text-muted">
            {commentPlace(item)}
            {item.created_at ? ` · ${item.created_at}` : ""}
          </span>
        </p>
        <p className="mt-1 whitespace-pre-wrap text-[13px] leading-5 text-[#374151]">{item.body}</p>
        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
          <span className={`rounded-full px-2 py-px font-medium ${stateClass(item.feedback)}`}>
            {inPending ? "In the revision" : feedbackStateLabel(item.feedback)}
          </span>
          {item.replies > 0 && (
            <span className="text-muted">
              {item.replies} repl{item.replies === 1 ? "y" : "ies"}
            </span>
          )}
          {working && <span className="spinner" aria-hidden />}
          {editable && !dismissed && (
            <button type="button" className="ml-auto font-medium text-muted underline underline-offset-2" disabled={locked} onClick={onDismiss}>
              Dismiss
            </button>
          )}
          {editable && dismissed && (
            <button type="button" className="ml-auto font-medium text-[#5b21b6] underline underline-offset-2" disabled={locked} onClick={onRestore}>
              Bring back
            </button>
          )}
        </p>
      </div>
    </li>
  );
}

function stateClass(state: FeedbackState): string {
  if (state === "applied") return "bg-[#ecfdf3] text-[#027a48]";
  if (state === "selected") return "bg-[#f6f3ff] text-[#5b21b6]";
  return "bg-[#f4f4f5] text-[#3f3f46]";
}

function RevisionCard({
  revision,
  headings,
  documents,
  baseline,
  allLines,
  onShowAll,
  locked,
  working,
  onRerun,
  onCompare,
  onAccept,
  onDiscard,
}: {
  revision: FeedbackRevision;
  headings: Map<string, string>;
  documents: { before?: string; after?: string };
  baseline?: NonNullable<SkillDetail["iterations"]>[number];
  allLines: boolean;
  onShowAll: () => void;
  locked: boolean;
  working: Working;
  onRerun: (model?: string, options?: SkillTestRunOptions) => Promise<void>;
  onCompare: (leftId: string, rightId: string) => void;
  onAccept: () => void;
  onDiscard: () => void;
}) {
  const lines = allLines ? revision.lines : revision.lines.slice(0, LINES_SHOWN);
  const count = revision.comment_ids.length;
  const rerun = rerunSettings(baseline);
  // A tester's run reads their own documents (generated_by names them); the creator's re-run reads the creator's.
  const testerBaseline = baseline?.generated_by?.trim() ?? "";
  const compareHint = !documents.before
    ? "There is no earlier test document to compare with."
    : !documents.after
      ? "Re-run the skill to get a document to compare."
      : "";
  return (
    <div className="border-t border-hairline bg-[#faf9ff] px-5 py-4">
      <p className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[#fffaeb] px-2.5 py-0.5 text-[11px] font-medium text-[#b54708]">Waiting for your decision</span>
        <span className="text-[13px] font-medium text-[#111]">
          Revised from {count} comment{count === 1 ? "" : "s"} · {versionLabel(revision.from_version)} → {versionLabel(revision.to_version)}
        </span>
      </p>
      {revision.summary && <p className="mt-2 whitespace-pre-wrap text-[13px] leading-5 text-[#374151]">{revision.summary}</p>}
      {revision.direction && <p className="mt-2 text-[12px] text-muted">Your direction: {revision.direction}</p>}

      {(revision.changed_fields.length > 0 || revision.changed_sections.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-medium text-muted">Changed:</span>
          {revision.changed_fields.map((field) => (
            <span key={`f-${field}`} className="rounded-full border border-hairline bg-white px-2 py-px text-[#3f3f46]">
              {fieldLabel(field)}
            </span>
          ))}
          {revision.changed_sections.map((id) => (
            <span key={`s-${id}`} className="rounded-full border border-hairline bg-white px-2 py-px text-[#3f3f46]">
              Section: {sectionLabel(id, headings)}
            </span>
          ))}
        </div>
      )}

      {revision.lines.length > 0 && (
        <div className="mt-3 overflow-hidden rounded-lg border border-hairline bg-white">
          <p className="border-b border-hairline px-3 py-1.5 text-[11px] font-medium text-muted">Lines removed and added in skill.md</p>
          <ul className="max-h-80 overflow-y-auto font-mono text-[12px] leading-5" aria-label="Changed lines">
            {lines.map((line, index) => (
              <li
                key={index}
                className={`whitespace-pre-wrap break-words px-3 ${line.op === "add" ? "bg-[#ecfdf3] text-[#05603a]" : "bg-[#fef3f2] text-[#b42318]"}`}
              >
                <span aria-hidden>{line.op === "add" ? "+ " : "− "}</span>
                <span className="sr-only">{line.op === "add" ? "Added: " : "Removed: "}</span>
                {line.text || " "}
              </li>
            ))}
          </ul>
          {!allLines && revision.lines.length > LINES_SHOWN && (
            <button type="button" className="w-full border-t border-hairline px-3 py-1.5 text-left text-[12px] font-medium text-[#5b21b6]" onClick={onShowAll}>
              Show all {revision.lines.length} changed lines
            </button>
          )}
        </div>
      )}

      <p className="mt-3 text-[12px] text-muted">
        This version is already saved. Re-run the skill to see the effect before you decide.
        {baseline && " The re-run uses the same answers and test case as the earlier document."}
      </p>
      {testerBaseline && (
        <p className="mt-1 text-[12px] text-[#b54708]">
          The earlier document was generated by {testerBaseline} from their own documents. A re-run uses your documents, so some differences may
          come from the inputs rather than the revision.
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-secondary" disabled={locked} onClick={() => void onRerun(rerun.model, rerun.options)}>
          Re-run Skill
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={locked || !documents.before || !documents.after}
          title={compareHint || undefined}
          onClick={() => onCompare(documents.before as string, documents.after as string)}
        >
          Compare with before
        </button>
        <span className="ml-auto flex items-center gap-2">
          <button type="button" className="btn btn-secondary" disabled={locked} onClick={onDiscard}>
            {working === "discard" && <span className="spinner" aria-hidden />}
            Discard
          </button>
          <button type="button" className="btn btn-primary" disabled={locked} onClick={onAccept}>
            {working === "accept" && <ButtonSpinner />}
            Accept
          </button>
        </span>
      </div>
      {compareHint && <p className="mt-1.5 text-[11px] text-muted">{compareHint}</p>}
    </div>
  );
}
