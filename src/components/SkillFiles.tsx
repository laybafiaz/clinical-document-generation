"use client";

import type { ReactNode } from "react";
import { PagedBlock } from "@/components/SkillDocumentReview";
import { backend } from "@/lib/client/backend";
import { FILE_PAGE, kindLabel, stageLabel, type SkillFile } from "@/lib/skillOptimize";

export function SkillFileCard({
  title,
  empty,
  files,
  skillId,
  onRemove,
  canRemove,
  busy,
  description,
  actions,
  alert,
}: {
  title: string;
  empty: string;
  files: SkillFile[];
  skillId: string;
  onRemove?: (file: SkillFile) => void;
  canRemove?: (file: SkillFile) => boolean;
  busy?: boolean;
  description?: string;
  actions?: ReactNode;
  // Shown under the header, beside the actions that caused it.
  alert?: ReactNode;
}) {
  return (
    <section className="surface-card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div>
          <h2 className="card-title">{title}</h2>
          <p className="mt-1 text-[12px] leading-5 text-muted">
            {description ?? `${files.length} file${files.length === 1 ? "" : "s"}`}
          </p>
        </div>
        {actions}
      </div>
      {alert && <div className="px-5 pb-4">{alert}</div>}
      {files.length === 0 ? (
        <p className="border-t border-hairline px-5 py-4 text-[13px] text-muted">{empty}</p>
      ) : (
        <PagedBlock rows={files} pageSize={FILE_PAGE}>
          {(page) => (
            <ul className="border-t border-hairline">
              {page.map((file) => (
                <SkillFileRow
                  key={file.id}
                  skillId={skillId}
                  file={file}
                  busy={busy}
                  onRemove={onRemove && (!canRemove || canRemove(file)) ? () => onRemove(file) : undefined}
                />
              ))}
            </ul>
          )}
        </PagedBlock>
      )}
    </section>
  );
}

export function SkillFileRow({
  skillId,
  file,
  onRemove,
  busy,
}: {
  skillId: string;
  file: SkillFile;
  onRemove?: () => void;
  busy?: boolean;
}) {
  return (
    <li className="flex items-center gap-3 border-t border-hairline px-5 py-3 first:border-t-0">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f6f3ff] text-[#5b21b6]" aria-hidden>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
          <path d="M7 3.5h7.2L19 8.2V20.5H7V3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M14 3.8V8.2h4.3" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <a href={backend.skillFileUrl(skillId, file.id)} className="block truncate text-[13px] font-medium text-[#111] hover:text-[#6b38fb]">
          {file.name}
        </a>
        <p className="mt-0.5 truncate text-[11px] text-faint">
          {kindLabel(file.kind)} · {stageLabel(file.stage)}
          {file.uploaded_by ? ` · ${file.uploaded_by}` : ""}
        </p>
      </div>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${file.name}`}
          disabled={busy}
          onClick={onRemove}
          className="btn btn-danger shrink-0"
        >
          Remove
        </button>
      )}
    </li>
  );
}
