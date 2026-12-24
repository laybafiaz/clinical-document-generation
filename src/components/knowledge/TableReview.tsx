"use client";
import { useState } from "react";
import { useKnowledge } from "./KnowledgeProvider";
import { knowledgeClient } from "@/lib/knowledge/client";
import { tableTitle } from "@/lib/knowledge/tables";
import { RenderedSection } from "./sources/RenderedSection";
import type { SourceTable, SourceSection } from "@/shared/knowledge/v2/model";
import { Drawer } from "@/components/ui/Drawer";
import { Modal } from "@/components/ui/Modal";
import { Banner } from "@/components/ui/Banner";
import { buttonClass, fieldClass } from "@/components/ui/classes";
import { toast } from "@/lib/client/toast";
export function TableReview({
  table,
  onOpenPage,
  initialOpen = false,
}: {
  table: SourceTable;
  onOpenPage: (page: number) => void;
  initialOpen?: boolean;
}) {
  const { refreshReviews } = useKnowledge();
  const [open, setOpen] = useState(initialOpen),
    [confirm, setConfirm] = useState(false),
    [comment, setComment] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const section: SourceSection = {
    section_id: table.section_id || table.table_id,
    doc_id: table.doc_id,
    parent_id: null,
    path: [],
    title: tableTitle(table),
    text: table.text,
    html: table.html,
    page_start: table.page_start,
    page_end: table.page_end,
  };
  async function submit(vote: 1 | -1) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await knowledgeClient.call("feedback", {
        target: { kind: "table", id: table.table_id },
        vote,
        ...(comment ? { comment } : {}),
      });
      toast.success(`Table review recorded (${result.feedback_id.slice(0, 8)}).`);
      setConfirm(false);
      setOpen(false);
      setComment("");
      await refreshReviews();
    } catch {
      setError("Review outcome could not be confirmed. Check history before sending again.");
    } finally {
      setPending(false);
    }
  }
  function problem() {
    if (!comment.trim()) {
      setError("Describe the problem before sending feedback.");
      return;
    }
    setError("");
    setConfirm(true);
  }
  return (
    <>
      <button className={buttonClass("secondary", "sm")} onClick={() => setOpen(true)}>
        Review table
      </button>
      <Drawer
        open={open}
        title={tableTitle(table)}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <p>
          {table.doc_id} · pages {table.page_start}–{table.page_end}
        </p>
        <Banner tone="warning" label="Automatic check">
          {table.reason || "This table has flagged printed values. Review does not change its automatic check."}
        </Banner>
        <p>
          Numbers: {table.numbers_found ?? "Not reported"} / {table.numbers_total ?? "Not reported"}
          {table.missing.length ? ` · Missing: ${table.missing.join(", ")}` : ""}
        </p>
        <RenderedSection section={section} chunks={[]} onSelect={() => onOpenPage(table.page_start)} />
        <button
          className={buttonClass("secondary", "sm")}
          onClick={() => {
            onOpenPage(table.page_start);
            setOpen(false);
          }}
        >
          Open page
        </button>
        <label className="knowledge-review-comment">
          Comment
          <textarea
            className={fieldClass}
            maxLength={2000}
            rows={4}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <footer className="knowledge-review-footer">
          <button className={buttonClass("primary")} disabled={pending} onClick={() => void submit(1)}>
            Confirm values
          </button>
          <button className={buttonClass("secondary")} disabled={pending} onClick={problem}>
            Report a problem
          </button>
        </footer>
        <Modal
          open={confirm}
          title="Confirm problem report"
          onClose={() => {
            if (!pending) setConfirm(false);
          }}
        >
          <p>{comment}</p>
          <button className={buttonClass("primary")} disabled={pending} onClick={() => void submit(-1)}>
            Send problem report
          </button>
        </Modal>
      </Drawer>
    </>
  );
}
export function TableReviewTrigger({ tableId, onOpenPage }: { tableId: string; onOpenPage: (page: number) => void }) {
  const [table, setTable] = useState<SourceTable | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  if (table) return <TableReview table={table} onOpenPage={onOpenPage} initialOpen />;
  return (
    <>
      <button
        className={buttonClass("secondary", "sm")}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setTable(await knowledgeClient.call("table", { table_id: tableId }));
            setError(false);
          } catch {
            setError(true);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Loading table…" : "Review table"}
      </button>
      {error && <p role="alert">Table is unavailable.</p>}
    </>
  );
}
