"use client";

// "Download conversation" in the Skill Studio's chat header: the whole Builder conversation as a file to share, in
// the format chosen (GET /api/skill-sessions/{sessionId}/transcript, server/skill-sessions/transcript.ts).
import { useEffect, useRef, useState } from "react";
import { backend } from "@/lib/client/backend";
import { noticeFromError } from "@/lib/client/errors";
import { toast } from "@/lib/client/toast";
import type { TranscriptFormat } from "@/shared/api/sessions";

export const CONVERSATION_FORMATS: { format: TranscriptFormat; label: string }[] = [
  { format: "md", label: "Markdown (.md)" },
  { format: "docx", label: "Word (.docx)" },
  { format: "json", label: "JSON (.json)" },
];

function save(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = fileName;
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function ConversationDownload({ sessionId, disabled }: { sessionId: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function download(format: TranscriptFormat) {
    setOpen(false);
    setWorking(true);
    try {
      const { blob, fileName } = await backend.skillSessionTranscript(sessionId, format);
      save(blob, fileName);
      toast.success("Conversation downloaded");
    } catch (err) {
      toast.error(noticeFromError(err, "actions").message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className="flex h-8 items-center rounded-xl border border-[#e4e4e7] bg-white px-2.5 text-[13px] font-medium text-[#18181b] transition hover:border-[#d4d4d8] disabled:opacity-50"
        disabled={disabled || working || !sessionId}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {working ? "Preparing…" : "Download conversation"}
      </button>
      {open && (
        <div role="menu" aria-label="Download conversation as" className="absolute right-0 top-full z-30 mt-1 flex w-44 flex-col rounded-xl border border-hairline bg-white p-1 shadow-lg">
          {CONVERSATION_FORMATS.map((item, index) => (
            <button
              key={item.format}
              ref={index === 0 ? firstRef : undefined}
              type="button"
              role="menuitem"
              className="rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[#18181b] hover:bg-[#f4f4f5] focus:bg-[#f4f4f5] focus:outline-none"
              onClick={() => void download(item.format)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
