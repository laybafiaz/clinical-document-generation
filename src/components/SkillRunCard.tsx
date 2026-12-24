"use client";

import { useEffect, useState } from "react";
import { PreRunQuestionList } from "@/components/PreRunDialog";
import { STATUS_CLASS } from "@/components/SampleTestPanel";
import { downloadTemplateDocument } from "@/components/SkillDocumentReview";
import { backend, type SkillDetail, type SkillPreRun, type SkillPreRunQuestion, type SkillRunResult, type SkillRunSummary, type SkillSessionRunPayload, type SkillSessionRunSetup } from "@/lib/client/backend";
import { noticeFromError } from "@/lib/client/errors";
import { toast } from "@/lib/client/toast";
import { REASON_TEXT, type DecisionReason } from "@/lib/decisions";
import { askable, MAX_TEST_CASE_CHARS, preRunOptions, startingAnswers } from "@/lib/preRun";
import { downloadTestDocument } from "@/lib/render/testDocument";
import { kindLabel } from "@/lib/skillOptimize";
import { regenerateOptions, SAMPLE_UNIT_STATUSES, STATUS_LABELS, type SampleUnitStatus } from "@/lib/sampleRun";

// Running the skill from the Builder chat (agent-conduct design 6.2): the run card asks what the test document's own
// pre-run step asks (the skill's inputs, structuring questions, what its text asks, and the template when there is a
// choice) and lets the owner choose the input documents; the result card shows each section's status, the decisions
// left for the author as a checklist, and the ways on from there. Runs from the chat are always the owner's, so the
// result is the owner's own document.

const errorText = (err: unknown): string => noticeFromError(err, "thread").message;

// A structuring question of the pre-run step (skills/preRun.ts names them structuring:<n>), as SkillDocumentReview
// reads them too.
const isStructuring = (question: SkillPreRunQuestion): boolean => question.id.startsWith("structuring:");

// The answers the card starts from: what the input documents suggest, then the owner's last structuring answers for
// a structuring question nothing was found for.
export function startingRunAnswers(questions: readonly SkillPreRunQuestion[], setup: Pick<SkillSessionRunSetup, "structuring">): Record<string, string> {
  const start = startingAnswers(questions);
  for (const question of questions) {
    const last = setup.structuring[question.question];
    if (isStructuring(question) && !start[question.id]?.trim() && last) start[question.id] = last;
  }
  return start;
}

// The run's body from the card. With the document agents, structuring answers go as the run's structuring answers
// (kept with the document, so the next card starts from them) and the declared inputs as its inputs, on top of the
// owner's last answers to the inputs the step did not ask again; every other answer joins the test case. All files
// chosen is no choice at all.
export function runPayload(
  setup: Pick<SkillSessionRunSetup, "agents" | "answers" | "input_keys" | "input_files">,
  questions: readonly SkillPreRunQuestion[],
  answers: Readonly<Record<string, string>>,
  files: ReadonlySet<string>,
): SkillSessionRunPayload {
  const structuringQuestions = setup.agents ? questions.filter(isStructuring) : [];
  const chosen = preRunOptions("", questions.filter((question) => !structuringQuestions.includes(question)), { ...answers }, { agents: setup.agents });
  const structuring = Object.fromEntries(
    structuringQuestions.flatMap((question) => ((answers[question.id] ?? "").trim() ? [[question.question, answers[question.id].trim()]] : [])),
  );
  const inputs = setup.agents
    ? Object.fromEntries(Object.entries({ ...setup.answers, ...chosen.answers }).filter(([key, value]) => setup.input_keys.includes(key) && value.trim()))
    : {};
  const all = setup.input_files.every((file) => files.has(file.name));
  return {
    answers: inputs,
    structuring,
    ...(chosen.test_inputs ? { test_inputs: chosen.test_inputs } : {}),
    ...(chosen.template ? { template: chosen.template } : {}),
    ...(all ? {} : { input_files: setup.input_files.filter((file) => files.has(file.name)).map((file) => file.name) }),
  };
}

function InputFiles({ setup, files, busy, onChange }: { setup: SkillSessionRunSetup; files: Set<string>; busy: boolean; onChange: (files: Set<string>) => void }) {
  if (!setup.input_files.length) return <p className="text-[12px] text-muted">No input document is attached.</p>;
  // Without the document agents a run reads every input document; there is nothing to choose.
  if (!setup.agents) return <p className="text-[12px] text-muted">Reads {setup.input_files.map((file) => file.name).join(", ")}.</p>;
  const toggle = (name: string) => {
    const next = new Set(files);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };
  return (
    <fieldset>
      <legend className="text-[12px] font-medium text-[#111]">Input documents this run reads</legend>
      <ul className="mt-1 grid gap-1">
        {setup.input_files.map((file) => (
          <li key={file.name} className="flex items-center gap-2 text-[12px]" data-run-file={file.name}>
            <input type="checkbox" aria-label={`Read ${file.name}`} checked={files.has(file.name)} disabled={busy} onChange={() => toggle(file.name)} />
            <span className="font-medium text-[#111]">{file.name}</span>
            <span className="text-muted">{kindLabel(file.kind)}</span>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

// The card that asks before a run. It reads the run's setup and the skill's questions when it opens; the run starts
// only from its button.
// The outline gate names the item "sections" and asks the colleague to accept the template mapping. The wording is
// the run gate's (lib/intake.ts runGate and the outline proposal question).
const mappingHeld = (reason: string): boolean => reason.includes("(sections)") && reason.includes("Accept the mapping");

export function SkillRunCard({
  sessionId,
  skillId,
  busy,
  onRun,
  onCancel,
  onSettled,
}: {
  sessionId: string;
  skillId: string;
  busy: boolean;
  onRun: (payload: SkillSessionRunPayload) => Promise<void>;
  onCancel: () => void;
  // After a mapping is accepted here, so the studio can reload the skill the checklist reads.
  onSettled?: () => void;
}) {
  const [setup, setSetup] = useState<SkillSessionRunSetup | null>(null);
  const [preRun, setPreRun] = useState<SkillPreRun | null>(null);
  const [failed, setFailed] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Set<string>>(new Set());
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([backend.skillSessionRunSetup(sessionId), backend.skillTestRunQuestions(skillId)])
      .then(([row, found]) => {
        if (!alive) return;
        const questions = askable(found.questions);
        setSetup(row);
        setPreRun({ ...found, questions });
        setAnswers(startingRunAnswers(questions, row));
        setFiles(new Set(row.input_files.map((file) => file.name)));
      })
      .catch((err) => {
        if (alive) setFailed(errorText(err));
      });
    return () => {
      alive = false;
    };
  }, [sessionId, skillId]);

  const payload = setup && preRun ? runPayload(setup, preRun.questions, answers, files) : null;
  const tooLong = (payload?.test_inputs ?? "").length > MAX_TEST_CASE_CHARS;
  const noFile = Boolean(setup?.agents && setup.input_files.length && !files.size);
  const blocked = !payload || !setup?.can_run || tooLong || noFile;
  const heldForMapping = Boolean(setup && !setup.can_run && mappingHeld(setup.reason));

  async function acceptMapping() {
    setAccepting(true);
    setFailed("");
    try {
      await backend.recordIntakeDecision(skillId, "outline", "confirmed");
      const row = await backend.skillSessionRunSetup(sessionId);
      setSetup(row);
      onSettled?.();
    } catch (err) {
      setFailed(errorText(err));
    } finally {
      setAccepting(false);
    }
  }

  return (
    <section className="rounded-2xl border border-hairline bg-white px-4 py-3" aria-label="Run the skill" data-run-card="ask">
      <h3 className="text-[14px] font-semibold text-[#111]">Run the skill</h3>
      {failed ? (
        <p className="mt-1 text-[13px] text-[#b42318]">{failed}</p>
      ) : !setup || !preRun ? (
        <p className="mt-1 text-[13px] text-muted">Reading what the skill asks…</p>
      ) : (
        <div className="mt-1 grid gap-3">
          <p className="text-[12px] leading-5 text-muted">
            {preRun.questions.length
              ? "What the skill asks its author, for this test run. A blank answer is left for the document to flag."
              : "The skill asks its author nothing before a run."}
          </p>
          {(preRun.questions.length > 0 || preRun.note) && <PreRunQuestionList questions={preRun.questions} note={preRun.note} answers={answers} onChange={setAnswers} />}
          <InputFiles setup={setup} files={files} busy={busy} onChange={setFiles} />
          {setup.notice && <p className="text-[12px] leading-5 text-muted">{setup.notice}</p>}
          {noFile && <p className="text-[12px] leading-5 text-[#b42318]">Choose at least one input document.</p>}
          {tooLong && (
            <p role="alert" className="text-[12px] leading-5 text-[#b42318]">
              These answers come to more than {MAX_TEST_CASE_CHARS.toLocaleString("en-US")} characters. Shorten some of them.
            </p>
          )}
          {setup.reason && (
            <p className="text-[12px] leading-5 text-[#b42318]" role="status">
              {setup.reason}
            </p>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-secondary" disabled={busy || accepting} onClick={onCancel}>
          Cancel
        </button>
        {heldForMapping && (
          <button type="button" className="btn btn-secondary" disabled={busy || accepting} onClick={() => void acceptMapping()}>
            Accept mapping
          </button>
        )}
        <button type="button" className="btn btn-ai" disabled={busy || accepting || blocked} title={setup?.reason || undefined} onClick={() => payload && void onRun(payload)}>
          Run
        </button>
      </div>
    </section>
  );
}

function StatusBadge({ status }: { status: string }) {
  const known = (SAMPLE_UNIT_STATUSES as readonly string[]).includes(status) ? (status as SampleUnitStatus) : "NEEDS_VALIDATION";
  return <span className={`inline-block shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_CLASS[known]}`}>{STATUS_LABELS[known]}</span>;
}

function countsText(counts: Readonly<Record<string, number>>): string {
  return SAMPLE_UNIT_STATUSES.filter((status) => (counts[status] ?? 0) > 0)
    .map((status) => `${counts[status]} ${STATUS_LABELS[status].toLowerCase()}`)
    .join(" · ");
}

interface ChecklistItem {
  key: string;
  heading: string;
  reasonText: string;
  options: string[];
}

// The decisions as a checklist from the full result, or from the transcript's summary after a reload.
function checklist(result: SkillRunResult | undefined, summary: SkillRunSummary | undefined): ChecklistItem[] {
  if (result) {
    return result.decisions.map((decision) => ({
      key: `${decision.section_id}:${decision.reason}`,
      heading: decision.heading,
      reasonText: decision.reason_text,
      options: decision.options.map((option) => option.label),
    }));
  }
  return (summary?.open_decisions ?? []).map((decision) => ({
    key: `${decision.section_id}:${decision.reason}`,
    heading: decision.heading,
    reasonText: REASON_TEXT[decision.reason as DecisionReason] ?? REASON_TEXT.other,
    options: [],
  }));
}

function DecisionChecklist({ items }: { items: ChecklistItem[] }) {
  const [done, setDone] = useState<Set<string>>(new Set());
  if (!items.length) return <p className="mt-2 text-[12px] text-muted">No decision is left for you.</p>;
  const toggle = (key: string) =>
    setDone((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <fieldset className="mt-3">
      <legend className="text-[12px] font-medium text-[#111]">Decisions left for you ({items.length - done.size} open)</legend>
      <ul className="mt-1 grid gap-2">
        {items.map((item) => (
          <li key={item.key} className="flex items-start gap-2 text-[12px] leading-5" data-decision={item.key}>
            <input type="checkbox" className="mt-1" aria-label={`Done: ${item.heading}`} checked={done.has(item.key)} onChange={() => toggle(item.key)} />
            <span>
              <span className="font-medium text-[#111]">{item.heading}</span>
              <span className="text-muted"> · {item.reasonText}</span>
              {item.options.length > 0 && <span className="block text-muted">Options: {item.options.join(", ")}.</span>}
            </span>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

// The Word file of one test document: written into the skill's template by the server when it has one, built in the
// browser otherwise, as the document view's own Download Word.
async function downloadWord(skill: SkillDetail, iterationId: string): Promise<void> {
  const iterations = skill.iterations ?? [];
  const index = iterations.findIndex((item) => item.id === iterationId);
  const iteration = iterations[index];
  if (!iteration) throw new Error("document_not_found");
  const hasTemplate = (skill.files ?? []).some((file) => file.kind === "template");
  if (hasTemplate && (await downloadTemplateDocument(skill.id, iterationId))) return;
  const files = new Set((skill.files ?? []).map((file) => file.id));
  const comments = (skill.comments ?? []).filter((item) => item.iteration_id === iterationId);
  await downloadTestDocument(iteration.output ?? "", skill.name || "Test document", index + 1, comments, undefined, { skillId: skill.id, files });
}

// The result of a run in the thread: the sections with their statuses (when the full result is at hand), the open
// decisions as a checklist, and Open document, Regenerate changed and Download Word.
export function SkillRunResultCard({
  sessionId,
  skill,
  summary,
  result,
  busy,
  onOpen,
  onRegenerate,
}: {
  sessionId: string;
  skill: SkillDetail;
  summary?: SkillRunSummary;
  result?: SkillRunResult;
  busy: boolean;
  onOpen: (iterationId: string) => void;
  onRegenerate: (payload: SkillSessionRunPayload) => Promise<void>;
}) {
  const iterationId = result?.iteration_id ?? summary?.iteration_id ?? "";
  const iteration = (skill.iterations ?? []).find((item) => item.id === iterationId);
  const number = (skill.iterations ?? []).findIndex((item) => item.id === iterationId) + 1;
  const sectioned = Boolean(iteration?.units?.length);
  const [working, setWorking] = useState(false);
  const counts = result?.counts ?? summary?.counts ?? {};

  async function regenerateChanged() {
    if (!iteration) return;
    setWorking(true);
    try {
      const setup = await backend.skillSessionRunSetup(sessionId);
      const changed = setup.last?.iteration_id === iterationId ? setup.last.changed : [];
      if (!changed.length) {
        toast.info(setup.last?.iteration_id === iterationId ? "No section changed since this document." : "Regenerate changed works from your latest test document.");
        return;
      }
      const inputs = setup.input_keys.map((key) => ({ key }));
      // The base document's structuring answers go with it, so its sections are rewritten from the same answers as
      // the rest; its test case and chosen input documents are reused by the server.
      await onRegenerate({ ...regenerateOptions(iteration, changed, iteration.answers ?? {}, inputs, ""), structuring: iteration.structuring_answers ?? {} });
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  async function download() {
    setWorking(true);
    try {
      await downloadWord(skill, iterationId);
      toast.success("Word document downloaded");
    } catch {
      toast.error("Could not build the Word document. Try again.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="rounded-2xl border border-hairline bg-white px-4 py-3" aria-label={`Result of Document ${number || ""}`.trim()} data-run-card="result">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[#111]">{number ? `Document ${number}` : "Test document"}</h3>
        <p className="text-[12px] text-muted">{countsText(counts) || (sectioned ? "" : "Written in one pass")}</p>
      </div>
      {result?.stop && <p className="mt-1 text-[12px] leading-5 text-[#b54708]">{result.stop.message}</p>}
      {(result?.dropped_files ?? []).length > 0 && (
        <p className="mt-1 text-[12px] leading-5 text-[#b54708]">Left out, since the skill no longer has them: {result!.dropped_files.join(", ")}.</p>
      )}
      {result?.input_notice && <p className="mt-1 text-[12px] leading-5 text-muted">{result.input_notice}</p>}
      {result && result.sections.length > 0 && (
        <ul className="mt-2 grid gap-1" aria-label="Sections">
          {result.sections.map((section) => (
            <li key={section.id} className="flex items-start justify-between gap-3 text-[12px] leading-5" data-section-id={section.id}>
              <span className="min-w-0">
                <span className="font-medium text-[#111]">{section.name}</span>
                <span className="text-muted">
                  {" "}
                  · {section.citations === 1 ? "1 citation" : `${section.citations} citations`}
                  {section.reason_text ? ` · ${section.reason_text}` : ""}
                </span>
              </span>
              <StatusBadge status={section.status} />
            </li>
          ))}
        </ul>
      )}
      {(sectioned || result?.engine === "agents") && <DecisionChecklist items={checklist(result, summary)} />}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {iteration && (
          <button type="button" className="btn btn-secondary" disabled={working} onClick={() => onOpen(iterationId)}>
            Open document
          </button>
        )}
        {sectioned && (
          <button type="button" className="btn btn-secondary" disabled={busy || working} onClick={() => void regenerateChanged()}>
            Regenerate changed
          </button>
        )}
        {iteration && (
          <button type="button" className="btn btn-secondary" disabled={working} onClick={() => void download()}>
            Download Word
          </button>
        )}
      </div>
    </section>
  );
}

