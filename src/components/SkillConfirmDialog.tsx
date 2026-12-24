"use client";

import { SkillDialog } from "@/components/SkillDialog";

export function SkillConfirmDialog({
  title,
  body,
  confirmLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <SkillDialog
      title={title}
      labelledBy="skill-confirm-title"
      onClose={busy ? () => undefined : onCancel}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirm}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <p className="px-6 py-4 text-[13px] leading-6 text-[#3f3f46]">{body}</p>
    </SkillDialog>
  );
}
