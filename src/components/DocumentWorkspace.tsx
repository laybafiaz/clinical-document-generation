"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { backend, type BackendDocumentDetail } from "@/lib/client/backend";
import { DEFAULT_DOCUMENT_MODEL, DOCUMENT_MODELS } from "@/lib/chat-models";
import { downloadTestDocument, pageHtml, pageSections, splitPages } from "@/lib/render/testDocument";
import { ButtonSpinner, GeneratingNotice, modelLabel } from "@/components/SkillDocumentReview";
import { SkillModelMenu } from "@/components/SkillModelMenu";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/client/toast";

const NO_LIVE_MODELS: ReadonlySet<string> = new Set();

/** A DocGen document started from a published Skill Studio skill: generate it, read it, export it. */
export function DocumentWorkspace({ document: initial }: { document: BackendDocumentDetail }) {
  const { user } = useAuth();
  const [doc, setDoc] = useState(initial);
  const [model, setModel] = useState(initial.model || DEFAULT_DOCUMENT_MODEL);
  const [menuOpen, setMenuOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const output = doc.output ?? "";
  const pages = output ? splitPages(output) : [];
  const isAuthor = Boolean(user?.email) && doc.owner.toLowerCase() === user?.email.toLowerCase();
  const locked = doc.read_only || doc.status === "approved";
  const canGenerate = isAuthor && !locked;

  useEffect(() => {
    if (!generating) return;
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);

  async function generate() {
    if (!canGenerate || generating) return;
    setError(null);
    setElapsed(0);
    setGenerating(true);
    try {
      setDoc(await backend.generateDocument(doc.id, model));
      toast.success(`${doc.title} is ready`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  }

  async function download() {
    if (!output || downloading) return;
    setDownloading(true);
    let built = false;
    try {
      await downloadTestDocument(output, doc.title, 1);
      built = true;
      await backend.recordDocumentDownload(doc.id);
      toast.success("Word document downloaded");
    } catch {
      toast.error(built ? "The Word file downloaded, but it was not saved on the audit trail. Try again." : "Could not build the Word document. Try again.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-hairline bg-white px-6 py-4">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <Link href="/docgen" className="text-[12px] font-medium text-[#6b38fb] no-underline hover:underline">
              ← Back to Documents
            </Link>
            <p className="eyebrow mt-2">{doc.kicker}</p>
            <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-[#111]">{doc.title}</h1>
            <p className="mt-1 text-[12.5px] text-muted">
              {doc.type} · v{doc.version} · {doc.owner}
              {doc.skill_id ? ` · Skill ${doc.skill_id} v${doc.skill_version}` : ""}
            </p>
            {doc.generated_at && (
              <p className="mt-1 text-[12px] text-muted">
                Generated {doc.generated_at}
                {doc.model ? ` with ${modelLabel(doc.model)}` : ""}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#f3eeff] px-2.5 py-1 font-mono text-[10.5px] uppercase text-[#6b38fb]">
              {doc.status}
            </span>
            {canGenerate && (
              <SkillModelMenu
                models={DOCUMENT_MODELS}
                value={model}
                liveIds={NO_LIVE_MODELS}
                open={menuOpen}
                disabled={generating}
                onOpenChange={setMenuOpen}
                onChange={setModel}
              />
            )}
            {canGenerate && (
              <button
                type="button"
                className="btn btn-ai inline-flex items-center gap-2"
                disabled={generating}
                aria-busy={generating}
                onClick={() => void generate()}
              >
                {generating ? (
                  <>
                    <ButtonSpinner />
                    Generating… {elapsed}s
                  </>
                ) : output ? (
                  "Generate Again"
                ) : (
                  "Generate Document"
                )}
              </button>
            )}
            {output && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={downloading || generating}
                onClick={() => void download()}
              >
                {downloading ? "Preparing…" : "Download Word"}
              </button>
            )}
          </div>
        </div>
      </div>

      {generating && <GeneratingNotice model={modelLabel(model)} elapsed={elapsed} />}
      {error && (
        <p role="alert" className="shrink-0 border-b border-hairline bg-[#fbf0ef] px-6 py-2 text-[13px] text-[#9a3d3a]">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto bg-[#e9eaee] px-4 py-6">
        {pages.length > 0 ? (
          pages.map((page, index) => (
            <div key={index} data-page={index + 1} className="mx-auto mb-6 w-full max-w-[816px] last:mb-0">
              <article className="word-page">
                {pageSections(page).map((part, partIndex) => (
                  <div key={partIndex} className="word-section">
                    <div dangerouslySetInnerHTML={{ __html: pageHtml(part.markdown) }} />
                  </div>
                ))}
              </article>
              <p className="mt-2 text-center text-[11px] text-muted">
                Page {index + 1} of {pages.length}
              </p>
            </div>
          ))
        ) : (
          <div className="mx-auto max-w-[560px] rounded-xl border border-hairline bg-white px-6 py-8 text-center">
            <p className="text-[15px] font-semibold text-[#111]">Nothing generated yet</p>
            <p className="mt-2 text-[13px] leading-6 text-muted">
              {canGenerate
                ? "Generate the document from its published skill. The skill's rules, sections and documents are used."
                : locked
                  ? "This document is locked."
                  : "Only the document's author can generate it."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
