"use client";

import { useState } from "react";
import { backend } from "@/lib/client/backend";
import { noticeFromError } from "@/lib/client/errors";
import { toast } from "@/lib/client/toast";
import type { IntakeDecisionKind, IntakeItem, IntakeState } from "@/shared/api/skills";
import { actionsFor, holdsSubmission, sourceText, statusText } from "@/components/skillIntakeText";
import { isOpen } from "@/lib/intake";

const CHIP: Record<IntakeItem["status"], string> = {
  unsatisfied: "bg-[#fff4ed] text-[#b93815]",
  proposed: "bg-[#f6f3ff] text-[#5b21b6]",
  satisfied: "bg-[#ecfdf3] text-[#027a48]",
  declined: "bg-[#f4f4f5] text-[#3f3f46]",
  not_applicable: "bg-[#f4f4f5] text-[#3f3f46]",
};

// A row's frame: an item that holds review now (highlighted), the next one the Builder asks, or any other.
function rowFrame(next: boolean, highlighted: boolean): string {
  if (highlighted) return "border-[#f5c46b] bg-[#fffaf0]";
  return next ? "border-[#c4b5fd] bg-[#faf8ff]" : "border-hairline bg-white";
}

function ItemRow({ item, next, highlighted, busy, onDecide }: { item: IntakeItem; next: boolean; highlighted: boolean; busy: boolean; onDecide: (item: IntakeItem, decision: IntakeDecisionKind) => void }) {
  const source = sourceText(item);
  const actions = actionsFor(item);
  return (
    <li data-intake-item={item.id} data-next={next ? "true" : undefined} data-highlighted={highlighted ? "true" : undefined} className={`rounded-lg border px-3 py-2 ${rowFrame(next, highlighted)}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${CHIP[item.status]}`}>{statusText(item.status)}</span>
        <span className="text-[13px] font-medium text-[#111]">{item.label}</span>
        {holdsSubmission(item) && <span className="text-[11px] text-muted">Needed before review</span>}
        {next && <span className="text-[11px] font-medium text-[#5b21b6]">Next</span>}
      </div>
      {(item.value_summary || source) && (
        <p className="mt-1 text-[12px] leading-5 text-[#3f3f46]">
          {item.value_summary}
          {item.value_summary && source ? " · " : ""}
          {source && <span className="text-muted">{source}</span>}
        </p>
      )}
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-muted">Why it matters</summary>
        <p className="mt-1 text-[12px] leading-5 text-[#3f3f46]">{item.why_it_matters}</p>
      </details>
      {actions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {actions.map((action) => (
            <button key={action.decision} type="button" className="btn btn-secondary" disabled={busy} onClick={() => onDecide(item, action.decision)}>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

// What the Skill Builder still needs. Read from the server's intake state; the buttons record the owner's own decision
// (POST /api/skills/{id}/intake) and the reply replaces the state. Nothing here edits a value.
//
// Compact (the Skill Studio, under the composer): one summary line, "What the skill still needs: N", collapsed until
// the colleague opens it, so the chat is not crowded by an always-open block (#318 took the open panel out); opened,
// it is the full checklist with its actions. `expanded` and `onToggle` let the page open it, and `highlight` marks
// the items that hold SME review when a review was refused for them (SkillCreateStudio.tsx).
export function SkillIntakeChecklist({
  skillId,
  intake,
  busy,
  onState,
  compact = false,
  expanded,
  onToggle,
  highlight,
}: {
  skillId: string;
  intake?: IntakeState;
  busy: boolean;
  onState: (state: IntakeState) => void;
  compact?: boolean;
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  highlight?: readonly string[];
}) {
  const [sending, setSending] = useState(false);
  if (!intake || !skillId) return null;

  async function decide(item: IntakeItem, decision: IntakeDecisionKind) {
    setSending(true);
    try {
      onState(await backend.recordIntakeDecision(skillId, item.id, decision));
    } catch (err) {
      toast.error(noticeFromError(err, "actions").message);
    } finally {
      setSending(false);
    }
  }

  const needed = intake.items.filter(isOpen).length;
  const open = expanded ?? !compact;
  return (
    <details
      open={open}
      onToggle={(event) => onToggle?.((event.currentTarget as HTMLDetailsElement).open)}
      className={compact ? "rounded-xl border border-hairline bg-[#fafafa] px-3 py-1.5" : "border-b border-hairline bg-[#fafafa] px-4 py-2"}
      aria-label="Intake checklist"
    >
      <summary className="cursor-pointer text-[13px] font-medium text-[#111]">
        {compact ? `What the skill still needs: ${needed}` : "What the skill still needs"}
        {intake.open_for_submit.length > 0 && <span className="ml-2 text-[12px] font-normal text-muted">{intake.open_for_submit.length} before review</span>}
      </summary>
      {highlight && highlight.length > 0 && (
        <p className="mt-2 text-[12px] leading-5 text-[#8a5d12]" role="status">
          SME review starts once the highlighted items are settled. Answer them in the chat, or use the buttons where an item offers them.
        </p>
      )}
      <ul className="mt-2 flex max-h-64 flex-col gap-1.5 overflow-y-auto">
        {intake.items.map((item) => (
          <ItemRow key={item.id} item={item} next={intake.next === item.id} highlighted={Boolean(highlight?.includes(item.id))} busy={busy || sending} onDecide={(row, decision) => void decide(row, decision)} />
        ))}
      </ul>
    </details>
  );
}
