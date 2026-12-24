"use client";

import { useRef, useState } from "react";
import { SectionSourcesEditor } from "@/components/SectionSourcesEditor";
import { SkillConfirmDialog } from "@/components/SkillConfirmDialog";
import { SkillDocumentReview } from "@/components/SkillDocumentReview";
import { SkillFileCard } from "@/components/SkillFiles";
import { SkillIterationCompare } from "@/components/SkillIterationCompare";
import { UploadWarnings } from "@/components/UploadWarnings";
import type { SkillDetail, SkillTestRunOptions } from "@/lib/client/backend";
import { KIND_OPTIONS, supportingFiles, type FileKind, type SkillFile } from "@/lib/skillOptimize";
import { DOCUMENT_EXTENSIONS, acceptFor } from "@/lib/skillUploads";

export function SkillOptimizePanel({
  skill, skillId, busy, notice, openId, onOpened, onGenerate, onRevise, onUpload, onRemove, onDismissNotice,
  uploadWarnings = [], onDismissUploadWarnings, onSkillChanged,
}: {
  skill: SkillDetail | null; skillId: string;
  busy: boolean; notice: string | null;
  openId?: string; onOpened?: () => void;
  onGenerate: (model: string, options?: SkillTestRunOptions) => Promise<void>;
  onRevise?: (documentNumber: number) => void;
  onUpload: (files: FileList | null, kind: FileKind) => Promise<void>;
  onRemove: (file: SkillFile) => Promise<void>;
  onDismissNotice: () => void;
  uploadWarnings?: readonly string[];
  onDismissUploadWarnings?: () => void;
  // The skill as the server holds it after the owner changed a section here (the sources editor).
  onSkillChanged?: (skill: SkillDetail) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<FileKind>("reference");
  const [compare, setCompare] = useState(false);
  const [pending, setPending] = useState<SkillFile | null>(null);
  const files = supportingFiles(skill?.files ?? []);
  const iterations = skill?.iterations ?? [];
  const option = KIND_OPTIONS.find((item) => item.id === kind) ?? KIND_OPTIONS[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <SkillFileCard
        title="Supporting documents"
        description="References travel with the skill. Add an output template, a training example, or a held-out validation file."
        empty="Add an approved reference, an output template, or a training or validation example."
        files={files} skillId={skillId} busy={busy} onRemove={setPending}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="opt-file-kind">Document kind</label>
            <select id="opt-file-kind" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as FileKind)} className="rounded-lg border border-hairline bg-white px-2.5 py-1.5 text-[12px] text-[#111]">
              {KIND_OPTIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>Add Document</button>
            <input ref={fileRef} type="file" multiple accept={acceptFor(DOCUMENT_EXTENSIONS)} className="sr-only" onChange={(e) => { void onUpload(e.target.files, option.id); e.target.value = ""; }} />
          </div>
        }
        alert={uploadWarnings.length > 0 && onDismissUploadWarnings && <UploadWarnings warnings={uploadWarnings} onDismiss={onDismissUploadWarnings} />}
      />
      {notice && (
        <p className="rounded-xl border border-[#bbf7d0] bg-[#ecfdf3] px-4 py-3 text-[13px] leading-5 text-[#027a48]">
          {notice}{" "}<button type="button" className="font-medium underline underline-offset-2" onClick={onDismissNotice}>Dismiss</button>
        </p>
      )}

      {skill && onSkillChanged && <SectionSourcesEditor skill={skill} busy={busy} onSaved={onSkillChanged} />}

      <section className="surface-card min-h-0 overflow-hidden">
        <SkillDocumentReview
          skill={skill ?? { iterations: [], comments: [] } as unknown as import("@/lib/client/backend").SkillDetail}
          role="creator" busy={busy} layout="page"
          openId={openId} onOpened={onOpened}
          onGenerate={onGenerate}
          onRevise={onRevise}
          onCompare={iterations.length > 1 ? () => setCompare(true) : undefined}
        />
      </section>

      {compare && iterations.length > 1 && <SkillIterationCompare iterations={iterations} skillId={skillId} ownerEmail={skill?.owner} onClose={() => setCompare(false)} />}
      {pending && (
        <SkillConfirmDialog
          title={`Remove ${pending.name}?`}
          body="The file leaves this skill. The next generated document uses the remaining set."
          confirmLabel="Remove" busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => { const f = pending; void onRemove(f).then(() => setPending(null)); }}
        />
      )}
    </div>
  );
}
