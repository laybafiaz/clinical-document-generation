"use client";

import { useState } from "react";
import { backend } from "@/lib/client/backend";

interface PanelFile {
  id: string;
  name: string;
  kind: string;
}

interface PanelUpload {
  key: number;
  name: string;
  progress: number;
}

// The groups the chat's files fall into, by what the creator said each one is, in this order.
const GROUPS: { kinds: string[]; one: string; many: string }[] = [
  { kinds: ["training"], one: "Output file", many: "Output files" },
  { kinds: ["reference"], one: "Input file", many: "Input files" },
  { kinds: ["template"], one: "Template", many: "Templates" },
  { kinds: ["validation"], one: "Validation example", many: "Validation examples" },
];

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className={`h-3.5 w-3.5 shrink-0 text-[#71717a] transition-transform ${open ? "rotate-90" : ""}`} aria-hidden>
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Above the Skill Studio chat's message box: the attached files, grouped as the creator named them in the chat
 * (Output files, Input files, ...), each group opening and closing, and the uploads with their progress.
 */
export function ChatFilesPanel({
  skillId,
  files,
  uploads,
  busy,
  onRemove,
  roles,
  onChangeKind,
}: {
  skillId: string;
  files: PanelFile[];
  uploads: PanelUpload[];
  busy: boolean;
  onRemove: (fileId: string) => void;
  /** The roles a file may be given here; with onChangeKind, each file gets a selector. */
  roles?: readonly { id: string; label: string }[];
  onChangeKind?: (file: PanelFile, kind: string) => void;
}) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const known = new Set(GROUPS.flatMap((group) => group.kinds));
  const groups = [
    ...GROUPS.map((group) => ({ ...group, rows: files.filter((file) => group.kinds.includes(file.kind)) })),
    { kinds: [], one: "Other file", many: "Other files", rows: files.filter((file) => !known.has(file.kind)) },
  ].filter((group) => group.rows.length > 0);
  if (!groups.length && !uploads.length) return null;
  const toggle = (label: string) => setClosed((current) => ({ ...current, [label]: !current[label] }));

  return (
    <div className="mb-2 overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white text-[13px]">
      {uploads.length > 0 && (
        <div className="border-b border-[#f0f0f2] px-3 py-2">
          <p className="mb-1 text-[12px] font-medium text-[#3f3f46]">Uploading {uploads.length === 1 ? "1 file" : `${uploads.length} files`}</p>
          <ul className="grid gap-1.5">
            {uploads.map((item) => {
              const percent = Math.round(item.progress * 100);
              return (
                <li key={item.key} className="grid gap-1">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-[#3f3f46]">
                    <span className="min-w-0 truncate">{item.name}</span>
                    <span className="shrink-0 tabular-nums text-[#71717a]">{percent}%</span>
                  </div>
                  <span
                    role="progressbar"
                    aria-label={`Uploading ${item.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    className="block h-[3px] overflow-hidden rounded-full bg-[#ede9fe]"
                  >
                    <span className="block h-full bg-[#6b38fb] transition-[width] duration-200" style={{ width: `${percent}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {groups.map((group) => {
        const label = group.rows.length === 1 ? group.one : group.many;
        const open = !closed[label];
        return (
          <div key={label} className="border-b border-[#f0f0f2] last:border-b-0">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => toggle(label)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium text-[#3f3f46] hover:bg-[#fafafa]"
            >
              <Chevron open={open} />
              <span>
                {group.rows.length} {label}
              </span>
            </button>
            {open && (
              <ul className="pb-1.5">
                {group.rows.map((file) => (
                  <li key={file.id} className="group/file flex items-center gap-2 py-1 pl-8 pr-2 hover:bg-[#fafafa]">
                    <a href={backend.skillFileUrl(skillId, file.id, { view: true })} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[#18181b] hover:text-[#6b38fb]">
                      {file.name}
                    </a>
                    {roles && onChangeKind && (
                      <select
                        aria-label={`Role of ${file.name}`}
                        value={file.kind}
                        disabled={busy}
                        onChange={(event) => onChangeKind(file, event.target.value)}
                        className="shrink-0 rounded-md border border-transparent bg-transparent py-0 pl-1 pr-5 text-[12px] text-[#71717a] hover:border-[#e4e4e7] hover:text-[#3f3f46]"
                      >
                        {!roles.some((item) => item.id === file.kind) && <option value={file.kind}>{file.kind}</option>}
                        {roles.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      disabled={busy}
                      onClick={() => onRemove(file.id)}
                      className="grid h-5 w-5 shrink-0 place-items-center rounded text-[#a1a1aa] opacity-0 hover:bg-[#ececee] hover:text-[#18181b] focus:opacity-100 group-hover/file:opacity-100"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
