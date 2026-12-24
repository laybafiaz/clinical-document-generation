"use client";

import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import type { CorrectionType, Evidence, Skill, SkillSection, Unit } from "@/lib/types";
import { api } from "@/lib/client/api";
import {
  applyArgs,
  chatIntent,
  chooseSection,
  evidenceQuery,
  flagReason,
  rewriteNotes,
  toExpandEvidence,
} from "@/lib/client/documentChat";
import { streamExpand, type ExpandInput } from "@/lib/client/expand";
import type { OnConflict, UploadItem } from "@/lib/client/documentFiles";
import type { ActionExtras } from "./ReviewDrawer";
import { DocumentFilesDialog, type DocumentFilesState } from "./DocumentFiles";

type DraftStatus = "streaming" | "ready" | "applied" | "discarded" | "failed";
type SectionRef = { id: string; heading: string };

export type ChatMessage =
  | { id: number; role: "user"; text: string }
  | { id: number; role: "agent"; text: string; error?: boolean }
  | {
      id: number;
      role: "draft";
      sectionId: string;
      heading: string;
      text: string;
      notes: string;
      // The section's version when the draft was written.
      baseVersion: number;
      mock?: boolean;
      status: DraftStatus;
      extras?: ActionExtras;
    }
  | { id: number; role: "evidence"; sectionId: string; heading: string; query: string; items: Evidence[]; chosen: number[]; used: boolean }
  | { id: number; role: "confirm"; request: string; named: SectionRef; selected: SectionRef; resolved: boolean };

type NewMessage = ChatMessage extends infer M ? (M extends ChatMessage ? Omit<M, "id"> : never) : never;
type Draft = Extract<ChatMessage, { role: "draft" }>;
type EvidenceCard = Extract<ChatMessage, { role: "evidence" }>;
type Confirm = Extract<ChatMessage, { role: "confirm" }>;

export interface ChatActionOptions {
  after?: string;
  reason?: string;
  assistNotes?: string;
  extras?: ActionExtras;
}

interface Props {
  skill: Skill;
  units: Record<string, Unit>; // keyed by sectionId
  activeSectionId: string | null;
  disabled: boolean; // a generation stream or a section action is running
  onSelectSection: (sectionId: string) => void;
  onAction: (unit: Unit, type: CorrectionType, options?: ChatActionOptions) => Promise<Unit>;
  onRegenerate: (sectionIds: string[]) => void;
  // The document's input files, for those who may see them: the + beside the message box opens them.
  files?: { docId: string; state: DocumentFilesState };
  // Why the signed-in person may not change a section (locked, not theirs, read only), or null when they may.
  blocked?: (sectionId: string) => string | null;
}

const FILES_HINT = {
  edit: "Press + to add, view or remove this document's files, or drop files here.",
  view: "Press + to view this document's files.",
};

const WELCOME =
  "Ask for a change to one section at a time. Select it under Sections or name it, for example " +
  "\u201cmake section 2 shorter\u201d, \u201cregenerate Background\u201d, \u201cfind evidence for pediatric dosing\u201d " +
  "or \u201cflag: the dates look wrong\u201d. A rewrite comes back as a draft, and nothing is saved until you press Apply. " +
  "Flag and regenerate act straight away. To approve a section, press Accept in its review panel.";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const ref = (section: SkillSection): SectionRef => ({ id: section.id, heading: section.heading });

/** The document chat: each turn rewrites, regenerates, flags or finds evidence for one section. */
export function DocumentChat({ skill, units, activeSectionId, disabled, onSelectSection, onAction, onRegenerate, files, blocked }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const nextId = useRef(1);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  function push(item: NewMessage): number {
    const id = nextId.current++;
    setMessages((prev) => [...prev, { ...item, id } as ChatMessage]);
    return id;
  }

  function update(id: number, patch: Partial<ChatMessage>) {
    setMessages((prev) => prev.map((item) => (item.id === id ? ({ ...item, ...patch } as ChatMessage) : item)));
  }

  const say = (text: string, error = false) => push({ role: "agent", text, error });

  async function writeDraft(section: SkillSection, unit: Unit, input: ExpandInput, extras?: ActionExtras) {
    const id = push({
      role: "draft",
      sectionId: section.id,
      heading: section.heading,
      text: "",
      notes: input.notes,
      baseVersion: unit.version,
      status: "streaming",
      extras,
    });
    try {
      const result = await streamExpand(unit.id, input, (text) => update(id, { text }));
      if (result.contentMd.trim()) {
        update(id, { text: result.contentMd, status: "ready", mock: result.mock === true });
      } else {
        update(id, { status: "failed" });
        say(result.note ?? "The model could not write a draft from that. Add more detail and try again.", true);
      }
    } catch (err) {
      update(id, { status: "failed" });
      say(message(err), true);
    }
  }

  async function send(text: string, sectionId?: string) {
    const request = text.trim();
    if (!request || busy || disabled) return;
    let section: SkillSection | undefined;
    if (sectionId) {
      section = skill.sections.find((s) => s.id === sectionId);
    } else {
      setDraft("");
      push({ role: "user", text: request });
      const choice = chooseSection(request, skill.sections, activeSectionId);
      if (choice.kind === "confirm") {
        push({ role: "confirm", request, named: ref(choice.named), selected: ref(choice.selected), resolved: false });
        return;
      }
      if (choice.kind === "section") section = choice.section;
    }
    if (!section) {
      say("Which section? Select one under Sections, or name it, for example \u201csection 2\u201d or its heading.");
      return;
    }
    const unit = units[section.id];
    if (!unit) {
      say(`${section.heading} has no generated text yet. Generate the document first.`);
      return;
    }
    onSelectSection(section.id);
    const intent = chatIntent(request, skill.sections);
    const refusal = intent === "accept" || intent === "evidence" ? null : blocked?.(section.id);
    if (refusal) {
      say(`${section.heading}: ${refusal}`);
      return;
    }
    const hasDraft = Boolean(unit.contentMd.trim());
    setBusy(true);
    try {
      switch (intent) {
        case "accept":
          say(`Approving ${section.heading} is done in its review panel, not in the chat. It is open now: press Accept there once you have read it.`);
          break;
        case "flag": {
          const reason = flagReason(request, skill.sections);
          await onAction(unit, "FLAG", { reason: reason || undefined });
          say(reason ? `Flagged ${section.heading} for validation: ${reason}` : `Flagged ${section.heading} for validation.`);
          break;
        }
        case "regenerate":
          onRegenerate([section.id]);
          say(`Regenerating ${section.heading}. The new text appears in the document when it is ready.`);
          break;
        case "evidence": {
          const found = await api.documentEvidence(unit.docId, section.id, evidenceQuery(request, skill.sections) || undefined);
          if (!found.evidence.length) {
            say(`No Library evidence matched ${section.heading}.`);
            break;
          }
          push({
            role: "evidence",
            sectionId: section.id,
            heading: section.heading,
            query: found.query,
            items: found.evidence,
            chosen: found.evidence.map((_, index) => index),
            used: false,
          });
          break;
        }
        case "rewrite":
          await writeDraft(section, unit, { notes: rewriteNotes(request, hasDraft), currentDraft: hasDraft ? unit.contentMd : undefined });
          break;
      }
    } catch (err) {
      say(message(err), true);
    } finally {
      setBusy(false);
    }
  }

  function confirm(item: Confirm, sectionId: string) {
    update(item.id, { resolved: true });
    void send(item.request, sectionId);
  }

  async function apply(item: Draft) {
    const unit = units[item.sectionId];
    if (!unit || busy || blocked?.(item.sectionId)) return;
    setBusy(true);
    try {
      const { type, after, assistNotes, expectedVersion } = applyArgs(item, unit);
      await onAction(unit, type, { after, assistNotes, extras: { ...item.extras, expectedVersion } });
      update(item.id, { status: "applied" });
      say(`Saved the draft to ${item.heading}.`);
    } catch (err) {
      say(message(err), true);
    } finally {
      setBusy(false);
    }
  }

  function toggleEvidence(item: EvidenceCard, index: number) {
    const chosen = item.chosen.includes(index) ? item.chosen.filter((i) => i !== index) : [...item.chosen, index].sort((a, b) => a - b);
    update(item.id, { chosen });
  }

  async function rewriteWithEvidence(item: EvidenceCard) {
    const section = skill.sections.find((s) => s.id === item.sectionId);
    const unit = units[item.sectionId];
    const picked = item.chosen.map((index) => item.items[index]).filter(Boolean);
    if (!section || !unit || !picked.length || busy || disabled || blocked?.(item.sectionId)) return;
    const hasDraft = Boolean(unit.contentMd.trim());
    update(item.id, { used: true });
    setBusy(true);
    try {
      await writeDraft(
        section,
        unit,
        {
          notes: rewriteNotes("Revise this section using the chosen Library evidence and cite it.", hasDraft),
          currentDraft: hasDraft ? unit.contentMd : undefined,
          evidence: toExpandEvidence(picked),
        },
        {
          citations: picked.map((e) => ({ sourceId: e.assetId, locator: e.locator })),
          ground: {
            query: item.query,
            assetIds: [...new Set(picked.map((e) => e.assetId))],
            locators: picked.map((e) => e.locator),
          },
        }
      );
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || disabled;
  const fileState = files?.state;
  const canAddFiles = Boolean(fileState?.canEdit);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={bodyRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
        <p className="text-[12.5px] leading-relaxed text-muted">
          {WELCOME}
          {fileState?.canView && ` ${fileState.canEdit ? FILES_HINT.edit : FILES_HINT.view}`}
        </p>
        {messages.map((item) => (
          <ChatItem
            key={item.id}
            item={item}
            locked={locked}
            blocked={item.role === "draft" || item.role === "evidence" ? blocked?.(item.sectionId) : null}
            onApply={(d) => void apply(d)}
            onDiscard={(d) => update(d.id, { status: "discarded" })}
            onToggleEvidence={toggleEvidence}
            onUseEvidence={(e) => void rewriteWithEvidence(e)}
            onConfirm={confirm}
          />
        ))}
        {busy && !messages.some((item) => item.role === "draft" && item.status === "streaming") && (
          <div className="ai-bubble ai-typing" role="status" aria-label="Working">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
      <form
        className="border-t border-hairline p-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void send(draft);
        }}
        onDragOver={canAddFiles ? (e: DragEvent) => e.preventDefault() : undefined}
        onDrop={
          canAddFiles
            ? (e: DragEvent) => {
                e.preventDefault();
                fileState?.addFiles(Array.from(e.dataTransfer.files));
              }
            : undefined
        }
      >
        {fileState && <ChatUploads uploads={fileState.uploads} onResolve={fileState.resolveConflict} onDismiss={fileState.dismiss} />}
        <div className="ai-box">
          {fileState?.canView && (
            <button
              type="button"
              className="ai-attach"
              aria-label={canAddFiles ? "Add or manage this document's files" : "View this document's files"}
              title={canAddFiles ? "Add or manage this document's files" : "View this document's files"}
              onClick={() => {
                setFilesOpen(true);
                fileState.load();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
          <label className="sr-only" htmlFor="documentChatInput">
            Message the document chat
          </label>
          <textarea
            id="documentChatInput"
            rows={2}
            value={draft}
            disabled={locked}
            placeholder={disabled ? "Waiting for generation to finish…" : "Ask for a change to a section…"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          <div className="ai-box-bar">
            <button className="ai-send" type="submit" aria-label="Send" disabled={locked || !draft.trim()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3.5 12 21 4l-6.5 16-2-7-7.5-1Z" />
              </svg>
            </button>
          </div>
        </div>
      </form>
      {files && filesOpen && <DocumentFilesDialog docId={files.docId} state={files.state} onClose={() => setFilesOpen(false)} />}
    </div>
  );
}

function uploadStatus(item: UploadItem): string {
  if (item.status === "waiting") return "waiting";
  if (item.status === "uploading") return item.progress < 1 ? `${Math.round(item.progress * 100)}%` : "checking";
  if (item.status === "done") return item.savedAs ? `added as ${item.savedAs}` : "added";
  return item.message ?? "failed";
}

// The document's uploads above the message box, so they stay in sight with the Files dialog closed, until each
// is dismissed.
export function ChatUploads({
  uploads,
  onResolve,
  onDismiss,
}: {
  uploads: UploadItem[];
  onResolve: (item: UploadItem, choice: OnConflict) => void;
  onDismiss: (item: UploadItem) => void;
}) {
  if (!uploads.length) return null;
  return (
    <div className="mb-2 space-y-1.5">
      <ul className="flex flex-wrap gap-1.5" aria-label="File uploads">
        {uploads.map((item) =>
          item.status === "conflict" ? (
            <li key={item.key} className="w-full rounded-lg border border-hairline bg-white px-2.5 py-2 text-[12px] leading-snug">
              <p>A file named {item.file.name} is already uploaded. Replace it, or keep both?</p>
              <div className="mt-1.5 flex gap-1.5">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onResolve(item, "replace")}>
                  Replace
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onResolve(item, "keep")}>
                  Keep Both
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onResolve(item, "cancel")}>
                  Cancel
                </button>
              </div>
            </li>
          ) : (
            <li
              key={item.key}
              className={`inline-flex max-w-full items-center gap-1 rounded-full py-1 pl-2.5 text-[12px] ${
                item.status === "failed" ? "bg-status-author/8 text-status-author" : "bg-ai-light text-ink"
              } ${item.status === "done" || item.status === "failed" ? "pr-1" : "pr-2.5"}`}
              role={item.status === "failed" ? "alert" : undefined}
            >
              <span className="min-w-0 truncate" title={item.file.name}>
                {item.file.name} · {uploadStatus(item)}
              </span>
              {(item.status === "done" || item.status === "failed") && (
                <button
                  type="button"
                  aria-label={`Dismiss ${item.file.name}`}
                  className="grid h-5 w-5 shrink-0 place-items-center rounded-full hover:bg-black/5"
                  onClick={() => onDismiss(item)}
                >
                  ×
                </button>
              )}
            </li>
          )
        )}
      </ul>
      <p className="text-[11px] leading-snug text-muted">Files are kept with this document. Generating from them is not available yet.</p>
    </div>
  );
}

export function ChatItem({
  item,
  locked,
  blocked,
  onApply,
  onDiscard,
  onToggleEvidence,
  onUseEvidence,
  onConfirm,
}: {
  item: ChatMessage;
  locked: boolean;
  // Why the item's section may not be changed: shown in place of its Apply or Rewrite button.
  blocked?: string | null;
  onApply: (item: Draft) => void;
  onDiscard: (item: Draft) => void;
  onToggleEvidence: (item: EvidenceCard, index: number) => void;
  onUseEvidence: (item: EvidenceCard) => void;
  onConfirm: (item: Confirm, sectionId: string) => void;
}) {
  if (item.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="ai-user-bubble whitespace-pre-wrap">{item.text}</div>
      </div>
    );
  }
  if (item.role === "agent") {
    return (
      <p className={`text-[13px] leading-relaxed ${item.error ? "text-status-author" : "text-ink"}`} role={item.error ? "alert" : undefined}>
        {item.text}
      </p>
    );
  }
  if (item.role === "confirm") {
    return (
      <div className="rounded-lg border border-hairline bg-white p-3">
        <p className="text-[12.5px] leading-relaxed">
          Your message mentions {item.named.heading}, but {item.selected.heading} is selected. Which section should this change?
        </p>
        {!item.resolved && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-sm" disabled={locked} onClick={() => onConfirm(item, item.named.id)}>
              Use {item.named.heading}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={locked} onClick={() => onConfirm(item, item.selected.id)}>
              Use {item.selected.heading}
            </button>
          </div>
        )}
      </div>
    );
  }
  if (item.role === "evidence") {
    return (
      <div className="rounded-lg border border-hairline bg-white p-3">
        <p className="eyebrow mb-1.5">Evidence for {item.heading}</p>
        <ul className="space-y-2">
          {item.items.map((e, i) => (
            <li key={`${e.assetId}-${e.locator}-${i}`} className="text-[12.5px] leading-snug">
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 shrink-0"
                  checked={item.chosen.includes(i)}
                  disabled={locked || item.used}
                  onChange={() => onToggleEvidence(item, i)}
                />
                <span>
                  <span className="block font-mono text-[10.5px] text-muted">{e.locator}</span>
                  <span className="line-clamp-3">{e.excerpt}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {!item.used &&
          (blocked ? (
            <p className="mt-2.5 text-[12px] leading-snug text-muted" role="note">
              {blocked}
            </p>
          ) : (
            <button type="button" className="btn btn-ai btn-sm mt-2.5" disabled={locked || !item.chosen.length} onClick={() => onUseEvidence(item)}>
              Rewrite With Chosen Evidence
            </button>
          ))}
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-hairline bg-white p-3">
      <p className="eyebrow mb-1.5">
        Draft for {item.heading}
        {item.status === "applied" ? " · saved" : item.status === "discarded" ? " · discarded" : ""}
      </p>
      {item.mock && (
        <p className="mb-1.5 text-[11.5px] leading-snug text-status-author">
          Mock draft: the offline model only restates your request. It is not a real rewrite.
        </p>
      )}
      <div className="max-h-[260px] overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-relaxed">
        {item.text || (item.status === "streaming" ? "Writing…" : "")}
      </div>
      {item.status === "ready" && blocked && (
        <p className="mt-2.5 text-[12px] leading-snug text-muted" role="note">
          {blocked}
        </p>
      )}
      {item.status === "ready" && !blocked && (
        <div className="mt-2.5 flex gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => onApply(item)}>
            Apply
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={locked} onClick={() => onDiscard(item)}>
            Discard
          </button>
        </div>
      )}
    </div>
  );
}
