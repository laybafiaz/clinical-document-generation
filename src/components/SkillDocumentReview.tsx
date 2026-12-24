"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { backend, type CommentAnchor, type SkillComment, type SkillDetail, type SkillPreRun, type SkillTestRun, type SkillTestRunOptions } from "@/lib/client/backend";
import { PreRunDialog } from "@/components/PreRunDialog";
import { askable, type PreRunChoice } from "@/lib/preRun";
import { currentAnswers, fallbackNotice, inputNotice, mergeAnswers, readSampleUnits, regenerateOptions, testRunSignature } from "@/lib/sampleRun";
import { SampleInputs, SampleSectionsPanel, SampleTestCase, sectionIdsByLabel } from "@/components/SampleTestPanel";
import { commentPlace, downloadTestDocument, pageHtml, pageSections, splitPages } from "@/lib/render/testDocument";
import { DEFAULT_DOCUMENT_MODEL, DOCUMENT_MODELS, famousModel } from "@/lib/chat-models";
import { SkillModelMenu } from "@/components/SkillModelMenu";
import { toast } from "@/lib/client/toast";
import { SKILL_EXPORT_NO_TEMPLATE } from "@/shared/api/skills";

const NO_LIVE_MODELS: ReadonlySet<string> = new Set();

export function modelLabel(id?: string): string {
  if (!id) return "";
  return famousModel(id)?.label ?? id;
}

type ReplyStatus = "resolved" | "outstanding";

const DOC_PAGE = 4;
const COMMENT_PAGE = 4;

const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  resolved: "Resolved",
  outstanding: "Outstanding",
};

// The files a test document's citations can name: its tester's own uploads on a tester's run, else the creator's.
// A tester's file may share a creator file's name, so each run links only to its own side's files.
function filesOfRun<F extends { stage: string; uploaded_by?: string }>(files: readonly F[], run: { generated_by_email?: string }): F[] {
  const tester = run.generated_by_email?.trim().toLowerCase();
  return files.filter((file) => (tester ? file.stage === "testing" && (file.uploaded_by ?? "").toLowerCase() === tester : file.stage !== "testing"));
}

function placeKey(place: CommentAnchor): string {
  return `${place.page}|${place.section}`;
}

function atPlace(comment: SkillComment, place: CommentAnchor): boolean {
  return (comment.page ?? 0) === place.page && (comment.section ?? "") === place.section;
}

function countLabel(items: SkillComment[], role: "creator" | "tester"): string {
  if (!items.length) return "No comments";
  const open = items.filter((item) => item.status === "open" || item.status === "outstanding").length;
  const total = `${items.length} comment${items.length === 1 ? "" : "s"}`;
  return role === "creator" && open ? `${total} · ${open} open` : total;
}

// The file name a download response gives (Content-Disposition, RFC 5987 or plain), or the fallback.
function attachmentName(response: Response, fallback: string): string {
  const header = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return fallback;
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

// The test document written into the skill's Word template by the server, saved as a file. False when the browser
// should build the file instead: the skill has no Word template (409 no_template), or the server was not reached.
// Any other refusal is an error.
export async function downloadTemplateDocument(skillId: string, iterationId: string): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(`/api/skills/${encodeURIComponent(skillId)}/iterations/${encodeURIComponent(iterationId)}/export?format=docx`, { credentials: "include" });
  } catch {
    return false;
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    if (response.status === 409 && body?.error?.code === SKILL_EXPORT_NO_TEMPLATE) return false;
    throw new Error(`template_export_${response.status}`);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = window.document.createElement("a");
  link.href = url;
  link.download = attachmentName(response, "Test_document.docx");
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return true;
}

// "3 sections regenerated from Document 2": a document made by regenerating some sections of another.
function regeneratedLabel(item: { based_on?: string; regenerated_sections?: string[] }, iterations: { id: string }[]): string {
  const count = (item.regenerated_sections ?? []).length;
  const base = iterations.findIndex((row) => row.id === item.based_on);
  const from = base >= 0 ? ` from Document ${base + 1}` : "";
  return `${count} section${count === 1 ? "" : "s"} regenerated${from}`;
}

export function ButtonSpinner() {
  return <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/35 border-t-white" aria-hidden />;
}

// A test document usually takes about 30 seconds; the bar fills over that time and then waits near the end.
const TYPICAL_SECONDS = 35;

export function GeneratingNotice({ model, elapsed }: { model: string; elapsed: number }) {
  const progress = Math.min(92, Math.round((elapsed / TYPICAL_SECONDS) * 100));
  const stage =
    elapsed < 5 ? "Reading the skill and its documents" : elapsed < TYPICAL_SECONDS ? "Writing the sections" : "Finishing the last section";
  return (
    <div role="status" aria-live="polite" className="border-b border-hairline bg-[#faf9ff] px-5 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink">
          <span className="spinner" aria-hidden />
          <span className="truncate">
            {stage}
            {model ? ` with ${model}` : ""}…
          </span>
        </p>
        <span className="shrink-0 text-[12px] tabular-nums text-muted">{elapsed}s</span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#ece8fb]">
        <div className="h-full rounded-full bg-[#6b38fb] transition-[width] duration-1000 ease-linear" style={{ width: `${progress}%` }} />
      </div>
      <p className="mt-1.5 text-[12px] text-muted">
        This usually takes about 30 seconds. The document opens as soon as it is ready.
      </p>
    </div>
  );
}

function statusClass(status: string) {
  if (status === "resolved") return "bg-[#ecfdf3] text-[#027a48]";
  if (status === "outstanding") return "bg-[#fffaeb] text-[#b54708]";
  return "bg-[#f4f4f5] text-[#3f3f46]";
}

export function PagedBlock<T>({
  rows,
  pageSize = 4,
  fill = false,
  children,
}: {
  rows: T[];
  pageSize?: number;
  fill?: boolean;
  children: (rows: T[]) => React.ReactNode;
}) {
  const [page, setPage] = useState(0);
  const [seenLength, setSeenLength] = useState(rows.length);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  // A row added to the list opens its page; a shorter list keeps the page in range.
  if (rows.length !== seenLength) {
    setSeenLength(rows.length);
    setPage(rows.length > seenLength ? Math.max(0, pageCount - 1) : Math.min(page, pageCount - 1));
  }
  const current = Math.min(page, pageCount - 1);
  const start = current * pageSize;

  const bar = (
    <PageBar
      start={start}
      end={Math.min(start + pageSize, rows.length)}
      total={rows.length}
      pageCount={pageCount}
      current={current}
      onPage={setPage}
    />
  );

  if (!fill) {
    return (
      <>
        {children(rows.slice(start, start + pageSize))}
        {bar}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children(rows.slice(start, start + pageSize))}</div>
      {bar}
    </div>
  );
}

function PageBar({
  start,
  end,
  total,
  pageCount,
  current,
  onPage,
}: {
  start: number;
  end: number;
  total: number;
  pageCount: number;
  current: number;
  onPage: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-hairline px-5 py-2.5 text-[12px] text-muted">
      <span>
        {start + 1}–{end} of {total}
      </span>
      <div className="flex gap-2">
        <button type="button" className="btn btn-secondary" disabled={current === 0} onClick={() => onPage(current - 1)}>
          Previous
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={current >= pageCount - 1}
          onClick={() => onPage(current + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function SkillDocumentReview({
  skill,
  role,
  busy,
  layout = "panel",
  onGenerate,
  onCompare,
  onRevise,
  onComment,
  onReply,
  featuredId,
  openId,
  onOpened,
  title = "Generated document",
}: {
  skill: SkillDetail;
  role: "creator" | "tester";
  busy: boolean;
  layout?: "panel" | "page";
  /** Document the creator attached to the publication request; shown first for the Business Administrator. */
  featuredId?: string;
  /** A just-generated document to open even if this view mounted after it arrived. */
  openId?: string;
  onOpened?: () => void;
  title?: string;
  // With the document agents, also the run's answers and, to regenerate some sections, the document and sections.
  onGenerate?: (model: string, options?: SkillTestRunOptions) => Promise<void>;
  onCompare?: () => void;
  onRevise?: (documentNumber: number) => void;
  onComment?: (iterationId: string, body: string, anchor?: CommentAnchor) => Promise<void>;
  onReply?: (commentId: string, body: string, status: ReplyStatus) => Promise<void>;
}) {
  const iterations = skill.iterations ?? [];
  const comments = skill.comments ?? [];
  const latestId = iterations[iterations.length - 1]?.id ?? "";
  const [selectedId, setSelectedId] = useState("");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [mark, setMark] = useState<{ documentId: string; place: CommentAnchor } | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const canMark = role === "tester" && Boolean(onComment);
  const showComments = role === "tester" || (skill.testers ?? []).length > 0 || comments.length > 0;
  // A tester runs on the model the server chooses (DF-12): the page shows it and sends none.
  const testerModel = role === "tester" ? skill.tester_model || DEFAULT_DOCUMENT_MODEL : "";
  const [chosenModel, setDocumentModel] = useState(DEFAULT_DOCUMENT_MODEL);
  const documentModel = testerModel || chosenModel;
  const sentModel = testerModel ? "" : documentModel;
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [asking, setAsking] = useState(false);
  const [preRun, setPreRun] = useState<SkillPreRun | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [posting, setPosting] = useState(false);
  const seen = useRef<string | null>(null);
  // The test panel, when this view can generate: whether the agents write the document, its inputs and what
  // changed since the viewer's latest one. Refreshed whenever the documents or the skill change.
  const [testRun, setTestRun] = useState<SkillTestRun | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // The answers to the skill's structuring questions, by question.
  const [structuring, setStructuring] = useState<Record<string, string>>({});
  const [testCase, setTestCase] = useState("");
  const [docView, setDocView] = useState<"pages" | "sections">("pages");
  const canGenerate = Boolean(onGenerate);
  const testRunKey = testRunSignature(skill);
  useEffect(() => {
    if (!canGenerate || !skill.id) return;
    let live = true;
    backend
      .skillTestRun(skill.id)
      .then((next) => {
        if (!live) return;
        setTestRun(next);
        setAnswers((prev) => mergeAnswers(prev, next.inputs));
        setStructuring((prev) => mergeAnswers(prev, next.structuring ?? []));
      })
      .catch(() => {
        if (live) setTestRun(null);
      });
    return () => {
      live = false;
    };
    // testRunKey names every field of the skill that changes the panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testRunKey, canGenerate]);
  // The agents write the next document whenever they are configured; each input document is handled on its own.
  const agents = Boolean(testRun?.agents);

  useEffect(() => {
    if (!generating) return;
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);

  // DF-457: what the skill needs from the author (its inputs not yet answered in the panel, its structuring
  // questions, what its text asks) and which template to follow come before the run.
  async function generate() {
    if (!onGenerate || generating || asking) return;
    if (!skill.id) return run();
    setAsking(true);
    let found: SkillPreRun | null = null;
    try {
      found = await backend.skillTestRunQuestions(skill.id, testCase, currentAnswers(answers, testRun?.inputs ?? []));
    } catch {
      toast.error("The skill's questions could not be read. Generating without them.");
    } finally {
      setAsking(false);
    }
    // A structuring question already answered in the panel is not asked again: its answer goes with the run.
    const questions = askable(found?.questions ?? []).filter((question) => !(agents && question.id.startsWith("structuring:") && structuring[question.question]?.trim()));
    if (found && questions.length) setPreRun({ ...found, questions });
    else await run();
  }

  async function run(chosen?: PreRunChoice) {
    if (!onGenerate) return;
    setPreRun(null);
    setElapsed(0);
    setGenerating(true);
    const caseText = chosen ? chosen.test_inputs : testCase;
    // The answers given in the dialog join the panel's, so the panel shows them and a regeneration keeps them.
    const merged = chosen?.answers && Object.keys(chosen.answers).length ? { ...answers, ...chosen.answers } : answers;
    if (merged !== answers) setAnswers(merged);
    try {
      await onGenerate(sentModel, {
        ...(agents ? { answers: currentAnswers(merged, testRun?.inputs ?? []), structuring: currentAnswers(structuring, testRun?.structuring ?? []) } : {}),
        ...(caseText.trim() ? { test_inputs: caseText } : {}),
        ...(chosen?.template ? { template: chosen.template } : {}),
      });
    } finally {
      setGenerating(false);
    }
  }

  // Regenerate some sections of the open document: a new document with those sections written again and every
  // other section kept unchanged from this one.
  async function regenerate(base: { id: string; test_inputs?: string }, sectionIds: string[]) {
    if (!onGenerate || generating) return;
    setElapsed(0);
    setGenerating(true);
    try {
      await onGenerate(sentModel, { ...regenerateOptions(base, sectionIds, answers, testRun?.inputs ?? [], testCase), structuring: currentAnswers(structuring, testRun?.structuring ?? []) });
      setDocView("sections");
    } finally {
      setGenerating(false);
    }
  }

  const iterationKey = iterations.map((item) => item.id).join(",");
  useEffect(() => {
    if (seen.current === iterationKey) return;
    const first = seen.current === null;
    seen.current = iterationKey;
    if (!latestId) return;
    const fresh = openId && iterationKey.split(",").includes(openId) ? openId : "";
    setSelectedId(fresh || (first && featuredId ? featuredId : latestId));
    if (!first || fresh) setOpen(true);
    if (fresh) onOpened?.();
  }, [iterationKey, latestId, featuredId, openId, onOpened]);

  const featuredIndex = featuredId ? iterations.findIndex((item) => item.id === featuredId) : -1;
  const featured = featuredIndex >= 0 ? iterations[featuredIndex] : null;

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const selected = iterations.find((item) => item.id === selectedId) ?? iterations[iterations.length - 1];
  const selectedIndex = Math.max(0, iterations.findIndex((item) => item.id === selected?.id));
  const docPageCount = Math.max(1, Math.ceil(iterations.length / DOC_PAGE));
  const docPage = Math.min(Math.floor(selectedIndex / DOC_PAGE), docPageCount - 1);
  const docStart = docPage * DOC_PAGE;
  const visibleDocs = iterations.slice(docStart, docStart + DOC_PAGE);
  const place = mark && mark.documentId === selected?.id ? mark.place : null;
  const setPlace = (next: CommentAnchor | null) => setMark(next && selected ? { documentId: selected.id, place: next } : null);
  const roots = comments.filter((item) => !item.parent_id && item.iteration_id === selected?.id);
  const shown = place ? roots.filter((item) => atPlace(item, place)) : roots;
  const outstandingElsewhere = comments.filter(
    (item) => !item.parent_id && item.status === "outstanding" && item.iteration_id && item.iteration_id !== selected?.id,
  );
  const pages = splitPages(selected?.output ?? "");
  const fileIds = useMemo(() => new Set((skill.files ?? []).map((file) => file.id)), [skill.files]);
  const selectedUnits = readSampleUnits(selected?.units);
  const idByLabel = sectionIdsByLabel(selectedUnits);
  const anchorFor = (next: CommentAnchor | null): CommentAnchor | undefined => {
    if (!next) return undefined;
    const sectionId = next.section ? idByLabel.get(next.section) : undefined;
    return sectionId ? { ...next, section_id: sectionId } : next;
  };
  const latestChanges = testRun?.changes && testRun.changes.iterationId === selected?.id ? testRun.changes : null;
  const [downloading, setDownloading] = useState(false);
  const hasTemplate = (skill.files ?? []).some((file) => file.kind === "template");

  async function download() {
    if (!selected) return;
    setDownloading(true);
    try {
      // With a template, the server writes the document into it; the browser builds the file when it cannot.
      if (hasTemplate && (await downloadTemplateDocument(skill.id, selected.id))) {
        toast.success("Word document downloaded");
        return;
      }
      await downloadTestDocument(
        selected.output ?? "",
        skill.name || "Test document",
        selectedIndex + 1,
        comments.filter((item) => item.iteration_id === selected.id),
        undefined,
        { skillId: skill.id, files: fileIds },
      );
      toast.success("Word document downloaded");
    } catch {
      toast.error("Could not build the Word document. Try again.");
    } finally {
      setDownloading(false);
    }
  }

  function pickPlace(next: CommentAnchor) {
    setPlace(next);
    if (canMark) noteRef.current?.focus();
  }

  function locate(comment: SkillComment) {
    const target = { page: comment.page ?? 0, section: comment.section ?? "" };
    if (!target.page) return;
    const root = pagesRef.current;
    const element =
      root?.querySelector(`[data-place="${CSS.escape(placeKey(target))}"]`) ??
      root?.querySelector(`[data-page="${target.page}"]`);
    element?.scrollIntoView({ behavior: "smooth", block: "center" });
    setPlace(target);
  }

  function showDocPage(nextPage: number) {
    const next = iterations[nextPage * DOC_PAGE];
    if (next) setSelectedId(next.id);
  }

  function openDocument(id: string) {
    setSelectedId(id);
    setMark(null);
    setOpen(true);
  }

  return (
    <div className={layout === "panel" ? "flex min-h-0 flex-1 flex-col overflow-y-auto" : "flex flex-col"}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
        <div>
          <h2 className="card-title">{title}</h2>
          <p className="mt-1 text-[12px] leading-5 text-muted">
            {iterations.length === 0
              ? "No documents yet"
              : `${iterations.length} document${iterations.length === 1 ? "" : "s"}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-2 whitespace-nowrap">
          {onCompare && (
            <button type="button" className="btn btn-secondary" onClick={onCompare}>
              Compare
            </button>
          )}
          {onGenerate && (
            <>
              {!agents && <SkillModelMenu
                models={DOCUMENT_MODELS}
                value={documentModel}
                liveIds={NO_LIVE_MODELS}
                open={modelMenuOpen}
                disabled={busy || generating || Boolean(testerModel)}
                onOpenChange={setModelMenuOpen}
                onChange={setDocumentModel}
              />}
              <button
                type="button"
                className="btn btn-ai inline-flex items-center gap-2"
                disabled={busy || generating || asking}
                aria-busy={generating || asking}
                onClick={() => void generate()}
              >
                {generating ? (
                  <>
                    <ButtonSpinner />
                    Generating… {elapsed}s
                  </>
                ) : asking ? (
                  <>
                    <ButtonSpinner />
                    Reading the skill&apos;s questions…
                  </>
                ) : role === "creator" ? (
                  iterations.length === 0 ? (
                    "Generate Test Document"
                  ) : (
                    "Generate Again"
                  )
                ) : (
                  "Generate a Test Document"
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {generating && <GeneratingNotice model={agents ? "the document agents" : modelLabel(documentModel)} elapsed={elapsed} />}
      {preRun && (
        <PreRunDialog
          questions={preRun.questions}
          note={preRun.note}
          testCase={testCase}
          agents={agents}
          onCancel={() => setPreRun(null)}
          onGenerate={(chosen) => void run(chosen)}
        />
      )}

      {onGenerate && role === "tester" && !(skill.files ?? []).some((file) => file.kind === "test-input") && (
        <p role="status" className="border-b border-hairline px-5 py-2 text-[12px] leading-5 text-muted">
          Add an input document first. Your test runs never use the creator&apos;s documents, so without one every fact is a placeholder.
        </p>
      )}

      {onGenerate && testRun?.notes && (
        <p role="status" className="border-b border-hairline bg-[#f4f6fb] px-5 py-2 text-[12px] leading-5 text-[#3f3f46]">
          {testRun.notes.message}
        </p>
      )}

      {onGenerate && agents && testRun && (
        <>
          <p className="border-b border-hairline px-5 py-2 text-[12px] leading-5 text-muted">
            The document agents write this test document from the skill&apos;s sections, with its conditions and inputs, reading the input documents
            attached for this run. Templates and output examples are not sent to them.
          </p>
          <SampleInputs
            testRun={testRun}
            answers={answers}
            structuring={structuring}
            disabled={busy || generating}
            onChange={setAnswers}
            onStructuringChange={setStructuring}
          />
          <SampleTestCase value={testCase} disabled={busy || generating} onChange={setTestCase} />
        </>
      )}

      {iterations.length === 0 ? (
        <p className="px-5 py-6 text-[13px] leading-6 text-muted">
          {!onGenerate
            ? "No test document has been generated."
            : role === "creator"
              ? "Generate a test document to see the output. You can change the skill and generate again before sending it for SME review."
              : "Generate a document, then leave comments on it."}
        </p>
      ) : (
        <>
          {/* The banner pins the attached document above a longer list; alone, its row already says Attached. */}
          {featured && iterations.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 border-b border-hairline bg-[#faf9ff] px-5 py-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ede9fe] text-[#5b21b6]" aria-hidden>
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
                  <path d="M7 3.5h7.2L19 8.2V20.5H7V3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                  <path d="M9.5 13.5l2 2 3.5-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-[0.04em] text-[#6b38fb]">Attached to the request</p>
                <p className="text-[13px] font-medium text-[#111]">
                  Document {featuredIndex + 1}
                  <span className="font-normal text-muted">
                    {" "}
                    · {featured.created_at}
                    {featured.model ? ` · ${modelLabel(featured.model)}` : ""}
                    {featured.generated_by ? ` · SME test by ${featured.generated_by}` : ""}
                  </span>
                </p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => openDocument(featured.id)}>
                Open Document
              </button>
            </div>
          )}
          <ul>
            {visibleDocs.map((item) => {
              const index = iterations.findIndex((row) => row.id === item.id);
              const documentComments = comments.filter((comment) => !comment.parent_id && comment.iteration_id === item.id);
              return (
                <li key={item.id} className="flex items-center gap-3 border-t border-hairline px-5 py-3 first:border-t-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f6f3ff] text-[#5b21b6]" aria-hidden>
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
                      <path d="M7 3.5h7.2L19 8.2V20.5H7V3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                      <path d="M14 3.8V8.2h4.3" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-[13px] font-medium text-[#111]">
                      Document {index + 1}
                      {item.id === featuredId && (
                        <span className="rounded-full bg-[#ede9fe] px-2 py-0.5 text-[10.5px] font-medium text-[#5b21b6]">Attached</span>
                      )}
                    </p>
                    <p className="text-[12px] text-muted">
                      {item.created_at}
                      {item.engine === "agents" ? " · Document agents" : item.model ? ` · ${modelLabel(item.model)}` : ""}
                      {item.fallback ? " · Without the document agents (PDF or image inputs)" : ""}
                      {item.based_on ? ` · ${regeneratedLabel(item, iterations)}` : ""}
                      {item.generated_by ? ` · SME test by ${item.generated_by}` : ""}
                      {showComments && ` · ${countLabel(documentComments, role)}`}
                    </p>
                  </div>
                  <button type="button" className="btn btn-secondary" onClick={() => openDocument(item.id)}>
                    Open
                  </button>
                </li>
              );
            })}
          </ul>
          <PageBar
            start={docStart}
            end={Math.min(docStart + DOC_PAGE, iterations.length)}
            total={iterations.length}
            pageCount={docPageCount}
            current={docPage}
            onPage={showDocPage}
          />

          {role === "tester" && outstandingElsewhere.length > 0 && (
            <PagedBlock rows={outstandingElsewhere} pageSize={3}>
              {(items) => (
                <section className="border-t border-[#f5e6c8] bg-[#fffaeb]">
                  <h3 className="px-5 pt-3 text-[12px] font-semibold text-[#b54708]">Outstanding on another document</h3>
                  <ul>
                    {items.map((item) => (
                      <li key={item.id} className="border-t border-[#f5e6c8] first:border-t-0">
                        <button
                          type="button"
                          className="w-full px-5 py-2.5 text-left text-[13px] text-[#7a4b12] hover:bg-[#fff6e0]"
                          onClick={() => item.iteration_id && openDocument(item.iteration_id)}
                        >
                          <span className="font-medium">{item.author_name}</span>
                          <span className="mt-0.5 block text-[12px] leading-5">{item.body}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </PagedBlock>
          )}
        </>
      )}

      {open && selected && (
        <div
          className="overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            className="modal h-[min(90vh,900px)] max-h-[90vh] max-w-[min(94vw,1240px)] overflow-hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="generated-document-title"
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-hairline px-6 py-4">
              <div className="min-w-0">
                <p className="eyebrow">Generated document</p>
                <h2 id="generated-document-title" className="mt-1 text-[18px] font-semibold tracking-[-0.02em] text-[#111]">
                  Document {selectedIndex + 1}
                </h2>
                <p className="mt-1 text-[12px] text-muted">
                  {selected.created_at}
                  {selected.engine === "agents" ? " · Document agents" : selected.model ? ` · ${modelLabel(selected.model)}` : ""}
                  {showComments && ` · ${countLabel(roots, role)}`}
                </p>
                {selectedUnits.length > 0 && (
                  <div className="mt-2 inline-flex rounded-full border border-hairline bg-[#f6f7f9] p-0.5" role="tablist" aria-label="Document view">
                    {(["pages", "sections"] as const).map((view) => (
                      <button
                        key={view}
                        type="button"
                        role="tab"
                        aria-selected={docView === view}
                        onClick={() => setDocView(view)}
                        className={`rounded-full px-3 py-1 text-[12px] font-medium ${docView === view ? "bg-white text-[#111] shadow-sm" : "text-muted"}`}
                      >
                        {view === "pages" ? "Pages" : "Sections & Sources"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {iterations.length > 1 && (
                  <div className="mr-1 flex items-center gap-2">
                    <span className="hidden text-[12px] text-muted sm:inline">
                      {selectedIndex + 1} of {iterations.length}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={selectedIndex === 0}
                      onClick={() => setSelectedId(iterations[selectedIndex - 1].id)}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={selectedIndex >= iterations.length - 1}
                      onClick={() => setSelectedId(iterations[selectedIndex + 1].id)}
                    >
                      Next
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={downloading}
                  onClick={() => void download()}
                >
                  {downloading ? "Preparing…" : "Download Word"}
                </button>
                {role === "creator" && onRevise && (
                  <button
                    type="button"
                    className="btn btn-ai"
                    onClick={() => {
                      setOpen(false);
                      onRevise(selectedIndex + 1);
                    }}
                  >
                    Revise Skill
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setOpen(false)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-hairline text-[#3f3f46] hover:bg-[#f4f4f5]"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            </div>
            <div className={`grid min-h-0 flex-1 overflow-hidden ${showComments ? "grid-rows-[minmax(160px,1fr)_minmax(220px,1.15fr)] lg:grid-rows-none lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]" : ""}`}>
              <div className="flex min-h-0 flex-col overflow-hidden border-b border-hairline bg-[#e9eaee] lg:border-b-0 lg:border-r">
                <div ref={pagesRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6">
                  {inputNotice(selected.input_notes) && (
                    <div role="status" className="mx-auto mb-4 w-full max-w-[816px] rounded-lg border border-hairline bg-[#f4f6fb] px-4 py-3 text-[12px] leading-5 text-[#3f3f46]">
                      {inputNotice(selected.input_notes)}
                    </div>
                  )}
                  {selected.fallback && (
                    <div role="status" className="mx-auto mb-4 w-full max-w-[816px] rounded-lg border border-[#f5e6c8] bg-[#fffaeb] px-4 py-3 text-[12px] leading-5 text-[#7a4b12]">
                      {fallbackNotice(selected.fallback.files)}
                    </div>
                  )}
                  {selected.stop && (
                    <div role="status" className="mx-auto mb-4 w-full max-w-[816px] rounded-lg border border-[#f5e6c8] bg-[#fffaeb] px-4 py-3 text-[12px] leading-5 text-[#7a4b12]">
                      {selected.stop.message}
                    </div>
                  )}
                  {docView === "sections" && selectedUnits.length > 0 ? (
                    <SampleSectionsPanel
                      key={selected.id}
                      iterationId={selected.id}
                      units={selected.units ?? []}
                      skillId={skill.id}
                      files={filesOfRun(skill.files ?? [], selected)}
                      changed={latestChanges?.sections}
                      removed={latestChanges?.removed}
                      sections={testRun?.sections}
                      skillWide={latestChanges?.skillWide}
                      busy={busy || generating}
                      onRegenerate={onGenerate && agents ? (ids) => regenerate(selected, ids) : undefined}
                    />
                  ) : (<>
                  {(selected.generated_by || selected.test_inputs || selected.template || (selected.input_files ?? []).length > 0) && (
                    <div className="mx-auto mb-4 w-full max-w-[816px] rounded-lg border border-hairline bg-white px-4 py-3 text-[12px] leading-5 text-[#3f3f46]">
                      <p className="font-semibold text-[#111]">
                        {selected.generated_by ? `SME test run by ${selected.generated_by}` : "Test run inputs"}
                      </p>
                      {(selected.input_files ?? []).length > 0 && (
                        <p className="mt-1">Documents used: {(selected.input_files ?? []).join(", ")}</p>
                      )}
                      {selected.template && <p className="mt-1">Template followed: {selected.template}</p>}
                      {selected.test_inputs && <p className="mt-1 whitespace-pre-wrap">Test case: {selected.test_inputs}</p>}
                    </div>
                  )}
                  {pages.map((page, index) => {
                    const pageNumber = index + 1;
                    return (
                      <div key={index} data-page={pageNumber} className="mx-auto mb-6 w-full max-w-[816px] last:mb-0">
                        <article className="word-page">
                          {pageSections(page).map((part, partIndex) => {
                            const here = { page: pageNumber, section: part.section };
                            const count = roots.filter((item) => atPlace(item, here)).length;
                            const label = commentPlace(here);
                            const active = place !== null && placeKey(place) === placeKey(here);
                            return (
                              <div
                                key={partIndex}
                                className="word-section"
                                data-place={placeKey(here)}
                                data-commented={count > 0 || undefined}
                                data-active={active || undefined}
                                data-markable={canMark || undefined}
                              >
                                <div dangerouslySetInnerHTML={{ __html: pageHtml(part.markdown, { skillId: skill.id, files: fileIds }) }} />
                                {(canMark || count > 0) && (
                                  <button
                                    type="button"
                                    className="word-section-action"
                                    aria-label={
                                      canMark
                                        ? `Comment on ${label}`
                                        : `Show ${count} comment${count === 1 ? "" : "s"} on ${label}`
                                    }
                                    title={canMark ? `Comment on ${label}` : `${count} comment${count === 1 ? "" : "s"}`}
                                    onClick={() => pickPlace(here)}
                                  >
                                    {count > 0 ? (
                                      count
                                    ) : (
                                      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" aria-hidden>
                                        <path
                                          d="M5 5.5h14v10H10l-4 3.5v-3.5H5v-10Z"
                                          stroke="currentColor"
                                          strokeWidth="1.7"
                                          strokeLinejoin="round"
                                        />
                                      </svg>
                                    )}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </article>
                        <p className="mt-2 text-center text-[11px] text-[#71717a]">
                          Page {pageNumber} of {pages.length}
                        </p>
                      </div>
                    );
                  })}
                  </>)}
                </div>
              </div>
              {showComments && (
              <section className="flex min-h-0 flex-col overflow-hidden bg-white" aria-live="polite">
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 py-3">
                  <h3 className="card-title">Comments</h3>
                  <span className="rounded-full bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46]">
                    {roots.length}
                  </span>
                </div>
                {place && (
                  <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline bg-[#f5f3ff] px-5 py-2 text-[12px] text-[#5b21b6]">
                    <span className="min-w-0 truncate">
                      Showing <span className="font-semibold">{commentPlace(place)}</span>
                    </span>
                    <button type="button" className="shrink-0 font-medium underline" onClick={() => setPlace(null)}>
                      Show All
                    </button>
                  </div>
                )}
                {shown.length === 0 ? (
                  <p className="min-h-0 flex-1 overflow-y-auto px-5 py-6 text-[13px] leading-6 text-muted">
                    {place
                      ? "No comments on this section yet."
                      : canMark
                        ? "No comments on this document. Use the comment button beside a section to mark it up."
                        : "No comments on this document."}
                  </p>
                ) : (
                  <PagedBlock key={`${selected.id}|${place ? placeKey(place) : ""}`} rows={shown} pageSize={COMMENT_PAGE} fill>
                    {(items) => (
                      <ul>
                        {items.map((item) => (
                          <CommentThread
                            key={item.id}
                            item={item}
                            replies={comments.filter((reply) => reply.parent_id === item.id)}
                            role={role}
                            busy={busy}
                            onReply={onReply}
                            onLocate={locate}
                          />
                        ))}
                      </ul>
                    )}
                  </PagedBlock>
                )}
                {canMark && onComment && (
                  <form
                    className="grid shrink-0 gap-2 border-t border-hairline px-5 py-4"
                    aria-busy={posting}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const text = note.trim();
                      if (!text || posting) return;
                      setPosting(true);
                      void onComment(selected.id, text, anchorFor(place))
                        .then(() => setNote(""))
                        .catch(() => undefined)
                        .finally(() => setPosting(false));
                    }}
                  >
                    <label className="grid gap-1 text-[12px] font-medium text-muted">
                      <span>
                        Comment on{" "}
                        <span className={place ? "font-semibold text-[#5b21b6]" : ""}>
                          {place ? commentPlace(place) : "the whole document"}
                        </span>
                      </span>
                      <textarea
                        ref={noteRef}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        readOnly={posting}
                        rows={2}
                        placeholder="The dose table is missing."
                        aria-label={place ? `Comment on ${commentPlace(place)}` : "Comment on the whole document"}
                        className="max-h-32 resize-y overflow-y-auto rounded-lg border border-hairline bg-white px-3 py-2 text-[13px] font-normal text-[#111] outline-none focus:border-[#c4b5fd]"
                      />
                    </label>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="btn btn-primary inline-flex items-center gap-2"
                        disabled={busy || posting || !note.trim()}
                      >
                        {posting ? (
                          <>
                            <ButtonSpinner />
                            Adding Comment…
                          </>
                        ) : (
                          "Add Comment"
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </section>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CommentThread({
  item,
  replies,
  role,
  busy,
  onReply,
  onLocate,
}: {
  item: SkillComment;
  replies: SkillComment[];
  role: "creator" | "tester";
  busy: boolean;
  onReply?: (commentId: string, body: string, status: ReplyStatus) => Promise<void>;
  onLocate?: (comment: SkillComment) => void;
}) {
  const [body, setBody] = useState("");
  const [status, setStatus] = useState<ReplyStatus | "">("");
  const [saving, setSaving] = useState(false);
  const canReply = role === "creator" && (item.status === "open" || item.status === "outstanding") && Boolean(onReply);
  const label = STATUS_LABEL[item.status] ?? item.status;
  const where = commentPlace(item);

  return (
    <li className="border-t border-hairline px-5 py-4 first:border-t-0">
      {item.page && onLocate ? (
        <button
          type="button"
          className="mb-1 max-w-full truncate rounded-full bg-[#f5f3ff] px-2.5 py-0.5 text-left text-[11px] font-medium text-[#5b21b6] hover:bg-[#ede9fe]"
          title={`Go to ${where}`}
          onClick={() => onLocate(item)}
        >
          {where}
        </button>
      ) : (
        <span className="mb-1 inline-block rounded-full bg-[#f4f4f5] px-2.5 py-0.5 text-[11px] font-medium text-[#52525b]">{where}</span>
      )}
      <div className="flex items-start justify-between gap-3">
        <p className="text-[14px] leading-6 text-[#111]">{item.body}</p>
        {label && (
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${statusClass(item.status)}`}>
            {label}
          </span>
        )}
      </div>
      <p className="mt-1 text-[12px] text-faint">
        {item.author_name}
        {item.created_at ? ` · ${item.created_at}` : ""}
      </p>
      {replies.length > 0 && (
        <div className="mt-3 max-h-48 overflow-y-auto overscroll-contain rounded-lg border border-[#efe6ff] bg-[#fcfbff]">
          <PagedBlock rows={replies} pageSize={3}>
            {(items) => (
              <ul className="grid gap-3 border-l-2 border-[#efe6ff] py-3 pl-3 pr-3">
                {items.map((reply) => (
                  <li key={reply.id}>
                    <p className="text-[13px] leading-6 text-[#111]">{reply.body}</p>
                    <p className="mt-1 text-[12px] text-faint">
                      {reply.author_name}
                      {reply.created_at ? ` · ${reply.created_at}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </PagedBlock>
        </div>
      )}
      {canReply && onReply && (
        <form
          className="mt-3 grid gap-3 rounded-xl border border-hairline bg-[#fbfbfc] p-3"
          aria-busy={saving}
          onSubmit={(event) => {
            event.preventDefault();
            const text = body.trim();
            if (!text || !status || saving) return;
            setSaving(true);
            void onReply(item.id, text, status)
              .then(() => {
                setBody("");
                setStatus("");
              })
              .catch(() => undefined)
              .finally(() => setSaving(false));
          }}
        >
          <label className="grid gap-1 text-[12px] font-medium text-muted">
            Response
            <textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              readOnly={saving}
              rows={2}
              className="max-h-28 resize-y overflow-y-auto rounded-lg border border-hairline bg-white px-3 py-2 text-[13px] font-normal text-[#111] outline-none focus:border-[#c4b5fd]"
            />
          </label>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Comment status</legend>
            {(["resolved", "outstanding"] as const).map((value) => {
              const on = status === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={on}
                  disabled={saving}
                  onClick={() => setStatus(value)}
                  className={`rounded-full border px-3 py-1 text-[12px] font-medium ${on ? "border-[#18181b] bg-[#18181b] text-white" : "border-hairline bg-white text-[#3f3f46]"}`}
                >
                  {STATUS_LABEL[value]}
                </button>
              );
            })}
          </fieldset>
          <button
            type="submit"
            className="btn btn-primary inline-flex w-fit items-center gap-2"
            disabled={busy || saving || !body.trim() || !status}
          >
            {saving ? (
              <>
                <ButtonSpinner />
                Saving Response…
              </>
            ) : (
              "Save Response"
            )}
          </button>
        </form>
      )}
    </li>
  );
}
