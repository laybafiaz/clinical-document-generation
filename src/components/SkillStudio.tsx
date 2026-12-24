"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/client/api";
import { backend, type SkillDetail } from "@/lib/client/backend";
import { useAuth } from "@/contexts/AuthContext";
import type { Skill } from "@/lib/types";

const CHIPS = [
  {
    label: "Scientific Response",
    prompt:
      "Write a skill that drafts a Scientific Response Document answering an unsolicited medical inquiry. Do not invent data.",
  },
  {
    label: "Quality Summary",
    prompt:
      "Write a skill for a product quality summary covering control strategy and storage.",
  },
  {
    label: "Safety Response",
    prompt:
      "Write a skill that drafts a safety response from the investigator brochure and approved sources.",
  },
];

function statusLabel(status: string): string {
  if (status === "mvp-review") return "MVP Test";
  if (status === "mvp-complete") return "MVP Test Complete";
  if (status === "needs-review") return "Admin Review";
  if (status === "draft") return "Draft";
  if (status === "published") return "Approved";
  if (status === "rejected") return "Rejected";
  if (status === "archived") return "Archived";
  return status.replace(/-/g, " ");
}

function studioSkill(detail: SkillDetail): Skill {
  const fromSections = detail.sections
    .map((section) => `## ${section.name}\n\n${section.content}`.trim())
    .join("\n\n")
    .trim();
  return {
    id: detail.id,
    version: detail.version,
    title: detail.name,
    sections: detail.sections.map((section) => ({
      id: section.name,
      heading: section.name,
      expectation: section.content,
      sources: [],
      contentHash: "",
    })),
    raw: detail.description.trim() || fromSections,
    status: detail.status === "published" ? "published" : "draft",
  };
}

export function SkillStudio({ skillId }: { skillId?: string }) {
  const router = useRouter();
  const { can } = useAuth();
  const [skill, setSkill] = useState<Skill | null>(null);
  const [backendId, setBackendId] = useState<string | null>(skillId ?? null);
  const [reviewStatus, setReviewStatus] = useState<string>("draft");
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<{ id: string; name: string }[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [log, setLog] = useState<{ role: "user" | "agent"; text: string }[]>([
    {
      role: "agent",
      text: "Describe the skill you want. I will write the markdown on the right. When it looks right, send it for review.",
    },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Affordances follow the backend's action table, not a local persona check.
  const canEdit = can("skill.edit") || can("skill.create");
  const canSubmit = can("skill.create");

  useEffect(() => {
    if (!skillId) return;
    let alive = true;
    api
      .getSkill(skillId)
      .then((local) => {
        if (!alive) return;
        setSkill(local);
        setReviewStatus(local.status ?? "draft");
      })
      .catch(() =>
        backend
          .getSkill(skillId)
          .then((remote) => {
            if (!alive) return;
            setBackendId(remote.id);
            setReviewStatus(remote.status);
            setSkill(studioSkill(remote));
          })
          .catch((err) => {
            if (alive) setError(err instanceof Error ? err.message : String(err));
          })
      );
    return () => {
      alive = false;
    };
  }, [skillId]);

  async function submit(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !canEdit || busy) return;
    const attached = attachments.map((file) => file.name);
    setBusy(true);
    setError(null);
    setLog((rows) => [
      ...rows,
      {
        role: "user",
        text: attached.length ? `${trimmed}\n\nAttached: ${attached.join(", ")}` : trimmed,
      },
    ]);
    setPrompt("");
    setAttachments([]);
    try {
      const next = await api.draftSkillFromPrompt(trimmed, skill?.id ?? skillId);
      const titled = skill?.title ? { ...next, title: skill.title } : next;
      setLog((rows) => [
        ...rows,
        {
          role: "agent",
          text: `Wrote ${titled.title}.md with ${titled.sections.length} section${
            titled.sections.length === 1 ? "" : "s"
          }. Review the file on the right, or send it for review.`,
        },
      ]);
      setSkill(titled);
      if (backendId) {
        await backend.updateSkill(backendId, {
          description: titled.raw,
          sections: titled.sections.map((section) => ({
            name: section.heading,
            content: section.expectation,
          })),
        });
      } else if (!skillId || skillId === "new") {
        router.replace(`/skills/${next.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function sendForReview() {
    if (!backendId || !canSubmit || busy || reviewStatus !== "draft") return;
    setBusy(true);
    setError(null);
    try {
      const next = await backend.submitSkill(backendId);
      setReviewStatus(next.status);
      setLog((rows) => [
        ...rows,
        {
          role: "agent",
          text: "Sent for review. A Business Administrator can publish, reject, or archive it.",
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function generateSample() {
    if (busy) return;
    if (!skill?.sections.length) {
      setError("Write the skill first. The sample document is built from its sections.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { doc } = await api.createDocument({
        skillId: skill.id,
        sourceIds: ["protocol", "inquiry", "csr", "ib"],
        modelId: "gemini-3.1-flash-lite",
        sample: true,
      });
      router.push(`/skills/${backendId ?? skill.id}/sample?doc=${encodeURIComponent(doc.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const readyToWrite = Boolean(prompt.trim()) && canEdit && !busy;
  const fileName = `${(skill?.title ?? "untitled").replace(/\s+/g, "-").toLowerCase()}.md`;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-white">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 py-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">
              Skill
            </p>
            <h1 className="truncate text-[18px] font-bold tracking-[-0.02em]">
              {skill?.title ?? "New skill"}
            </h1>
          </div>
          <span className="rounded-full bg-[#f4f5f7] px-2.5 py-1 text-[11px] font-semibold tracking-[0.04em] text-[#374151] uppercase">
            {statusLabel(reviewStatus)}
          </span>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-2">
          <section className="flex min-h-0 flex-col border-r border-hairline">
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div className="flex min-h-full flex-col justify-end gap-3">
                {log.map((m, i) => (
                  <div
                    key={`${m.role}-${i}`}
                    className={`max-w-[85%] whitespace-pre-wrap text-[15px] leading-[1.55] ${
                      m.role === "user"
                        ? "ml-auto rounded-3xl bg-[#f4f4f4] px-4 py-2.5 text-ink"
                        : "text-[#1f2937]"
                    }`}
                  >
                    {m.text}
                  </div>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                void submit(prompt);
              }}
              className="px-4 pt-3 pb-4"
            >
              <div className="w-full">
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {CHIPS.map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      className="rounded-full border border-[#e5e7eb] bg-white px-3 py-1 text-[12px] text-[#374151] hover:bg-[#f7f7f8] disabled:opacity-40"
                      disabled={!canEdit || busy}
                      onClick={() => submit(c.prompt)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <div className="rounded-[26px] border border-[#e5e7eb] bg-[#f7f7f8] px-3 py-2 shadow-[0_1px_2px_rgba(17,17,17,0.04)] focus-within:border-[#c5c5c5] focus-within:bg-white">
                  {attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5 px-1 pt-1">
                      {attachments.map((file) => (
                        <span
                          key={file.id}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-1 text-[12px] text-ink ring-1 ring-[#e5e7eb]"
                        >
                          <span className="max-w-[180px] truncate">{file.name}</span>
                          <button
                            type="button"
                            className="text-[#6b7280] hover:text-ink"
                            aria-label={`Remove ${file.name}`}
                            onClick={() =>
                              setAttachments((rows) => rows.filter((row) => row.id !== file.id))
                            }
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <label className="sr-only" htmlFor="skillPrompt">
                    Message
                  </label>
                  <textarea
                    id="skillPrompt"
                    rows={2}
                    className="block max-h-40 w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-[1.45] text-ink outline-none placeholder:text-[#8e8ea0]"
                    placeholder="Describe this skill"
                    value={prompt}
                    disabled={!canEdit || busy}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void submit(prompt);
                      }
                    }}
                  />
                  <div className="flex items-center justify-between px-1 pb-0.5">
                    <button
                      type="button"
                      className="inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-[13px] font-medium text-[#374151] hover:bg-[#ececf1] disabled:opacity-40"
                      disabled={!canEdit || busy}
                      onClick={() => fileRef.current?.click()}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                      </svg>
                      Attach Supporting Doc
                    </button>
                    <button
                      type="submit"
                      disabled={!readyToWrite}
                      aria-label="Write skill"
                      className={`grid h-8 w-8 place-items-center rounded-full ${
                        readyToWrite ? "bg-[#111] text-white" : "bg-[#d1d5db] text-white"
                      }`}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M12 19V5" />
                        <path d="m5 12 7-7 7 7" />
                      </svg>
                    </button>
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    className="hidden"
                    multiple
                    accept=".pdf,.doc,.docx,.txt,.md,.ppt,.pptx"
                    onChange={(event) => {
                      const list = event.target.files;
                      if (!list?.length) return;
                      setAttachments((rows) => [
                        ...rows,
                        ...Array.from(list).map((file) => ({
                          id: `${file.name}-${file.size}-${file.lastModified}`,
                          name: file.name,
                        })),
                      ]);
                      event.target.value = "";
                    }}
                  />
                </div>
              </div>
            </form>
          </section>

          <section className="flex min-h-0 flex-col">
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <span className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">
                Markdown
              </span>
              <span className="font-mono text-[12px] text-[#6b7280]">{fileName}</span>
            </div>
            {skill?.raw ? (
              <pre className="min-h-0 flex-1 overflow-auto px-5 py-4 font-mono text-[12px] leading-[1.6] whitespace-pre-wrap text-ink">
                {skill.raw}
              </pre>
            ) : (
              <div className="grid min-h-0 flex-1 place-content-center px-6">
                <p className="text-[15px] font-semibold text-ink">Nothing written yet</p>
                <p className="mt-1.5 max-w-[280px] text-[13px] leading-[1.5] text-muted">
                  Describe the skill on the left. The file will show up here.
                </p>
              </div>
            )}
          </section>
        </div>

        {error && (
          <p className="border-t border-[#f6c9c4] bg-[#fdecea] px-5 py-2 text-[13px] text-status-author">
            {error}
          </p>
        )}

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-4 py-3">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!backendId || busy || reviewStatus !== "draft" || !canSubmit}
            onClick={() => void sendForReview()}
          >
            Send for MVP Test
          </button>
          <button
            type="button"
            className="btn btn-ai"
            disabled={busy}
            onClick={() => void generateSample()}
          >
            Generate Sample Doc Using This Skill
          </button>
        </footer>
      </div>
    </div>
  );
}
