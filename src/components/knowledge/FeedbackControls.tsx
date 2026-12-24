"use client";
import { useState } from "react";
import { knowledgeClient } from "@/lib/knowledge/client";
import type { ToolRequest } from "@/shared/knowledge/v2/types";
import { Drawer } from "@/components/ui/Drawer";
import { Icon } from "@/components/ui/Icon";
import { buttonClass, fieldClass } from "@/components/ui/classes";
import { toast } from "@/lib/client/toast";
import { useKnowledge } from "./KnowledgeProvider";
export function FeedbackControls({ target, label }: { target: ToolRequest<"feedback">["target"]; label: string }) {
  const { refreshReviews } = useKnowledge();
  const [open, setOpen] = useState(false),
    [comment, setComment] = useState(""),
    [pending, setPending] = useState(false);
  async function submit(vote: 1 | -1) {
    if (pending) return;
    setPending(true);
    try {
      const result = await knowledgeClient.call("feedback", { target, vote, ...(comment ? { comment } : {}) });
      toast.success(`Feedback recorded (${result.feedback_id.slice(0, 8)}).`);
      setOpen(false);
      setComment("");
      await refreshReviews();
    } catch {
      toast.error("Feedback outcome could not be confirmed. Check history before sending again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <span className="knowledge-feedback">
      <button
        className={buttonClass("ghost", "sm")}
        aria-label={`Helpful: ${label}`}
        disabled={pending}
        onClick={() => void submit(1)}
      >
        <Icon name="thumb-up" size={14} />
      </button>
      <button
        className={buttonClass("ghost", "sm")}
        aria-label={`Problem: ${label}`}
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        <Icon name="thumb-down" size={14} />
      </button>
      <Drawer
        open={open}
        title={`Feedback: ${label}`}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <label className="block">
          Comment
          <textarea
            maxLength={2000}
            className={fieldClass}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        <button className={buttonClass("primary")} disabled={pending} onClick={() => void submit(-1)}>
          Send feedback
        </button>
      </Drawer>
    </span>
  );
}
