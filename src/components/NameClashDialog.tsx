"use client";

import { useCallback, useState } from "react";
import { SkillDialog } from "@/components/SkillDialog";
import type { NameClashChoice } from "@/lib/skillUploads";

/**
 * DF-9: what to do with an upload whose name the skill already has. `ask` opens the dialog and resolves with the
 * choice; `dialog` is rendered by the page. Closing the dialog cancels, so nothing is overwritten by accident.
 */
export function useNameClash() {
  const [pending, setPending] = useState<{ name: string; resolve: (choice: NameClashChoice) => void } | null>(null);
  const ask = useCallback((name: string) => new Promise<NameClashChoice>((resolve) => setPending({ name, resolve })), []);
  const answer = (choice: NameClashChoice) => {
    pending?.resolve(choice);
    setPending(null);
  };
  const dialog = pending ? (
    <SkillDialog
      title="A file with this name already exists"
      labelledBy="name-clash-title"
      onClose={() => answer("cancel")}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={() => answer("cancel")}>
            Cancel
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => answer("keep")}>
            Keep Both
          </button>
          <button type="button" className="btn btn-danger" onClick={() => answer("replace")}>
            Replace
          </button>
        </>
      }
    >
      <div className="grid gap-2 px-6 py-4 text-[13px] leading-6 text-[#3f3f46]">
        <p>
          <strong className="font-semibold text-[#111]">{pending.name}</strong> is already in this skill.
        </p>
        <ul className="list-disc pl-5">
          <li>Replace overwrites the existing file with the one you picked.</li>
          <li>Keep Both saves the new file under a new name and keeps the existing one.</li>
          <li>Cancel uploads nothing and leaves the existing file as it is.</li>
        </ul>
      </div>
    </SkillDialog>
  ) : null;
  return { ask, dialog };
}
