"use client";

import { useState } from "react";
import { SkillDialog } from "@/components/SkillDialog";
import type { SkillPreRunQuestion } from "@/lib/client/backend";
import { allowsOtherAnswer, foundAnswer, MAX_TEST_CASE_CHARS, preRunOptions, startingAnswers, type PreRunChoice } from "@/lib/preRun";

const OTHER = "__other__";

/**
 * DF-457: what the skill needs from the author before a test document, asked the way an assistant asks before
 * it starts: every question on one card, its options as choices to pick, "Other" for the author's own words, and
 * the answers already found in the input documents set apart to keep or change.
 */
export function PreRunDialog({
  questions,
  note,
  testCase,
  agents = true,
  onCancel,
  onGenerate,
}: {
  questions: SkillPreRunQuestion[];
  note: string;
  testCase: string;
  /** Whether the document agents write the run, so the declared inputs are sent as inputs rather than in the test case. */
  agents?: boolean;
  onCancel: () => void;
  onGenerate: (options: PreRunChoice) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => startingAnswers(questions));
  const options = preRunOptions(testCase, questions, answers, { agents });
  const tooLong = options.test_inputs.length > MAX_TEST_CASE_CHARS;
  const unanswered = questions.filter((question) => !(answers[question.id] ?? "").trim()).length;
  const answeredCount = questions.length - unanswered;

  return (
    <SkillDialog
      title="The skill needs a few answers"
      eyebrow="Before the test document"
      labelledBy="pre-run-title"
      wide
      onClose={onCancel}
      footer={
        <>
          <span className="mr-auto self-center text-[12px] text-muted" aria-live="polite">
            {answeredCount} of {questions.length} answered
            {unanswered ? ` · ${unanswered} left blank for the document to flag` : ""}
          </span>
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-ai" disabled={tooLong} onClick={() => onGenerate(options)}>
            Generate Test Document
          </button>
        </>
      }
    >
      <div className="grid gap-4 bg-[#f6f7f9] px-6 py-4">
        <p className="text-[12.5px] leading-5 text-muted">
          These are what the skill cannot settle on its own: the inputs its sections take, the choices that decide which sections apply, and what it
          tells the writer to ask. Pick an option or answer in your own words; a blank answer is left for the document to flag.
        </p>
        <PreRunQuestionList questions={questions} note={note} answers={answers} onChange={setAnswers} />
        {tooLong && (
          <p role="alert" className="text-[12px] text-status-author">
            The test case and these answers come to more than {MAX_TEST_CASE_CHARS.toLocaleString("en-US")} characters. Shorten some of them.
          </p>
        )}
      </div>
    </SkillDialog>
  );
}

/**
 * The questions themselves, as the dialog and the run card in the Builder chat (SkillRunCard.tsx) both ask them: the
 * open ones first, then those answered from the input documents, each with its options, "Other" for the author's own
 * words, and why the skill asks.
 */
export function PreRunQuestionList({
  questions,
  note,
  answers,
  onChange,
}: {
  questions: SkillPreRunQuestion[];
  note: string;
  answers: Record<string, string>;
  onChange: (answers: Record<string, string>) => void;
}) {
  // Which questions the author answered in their own words, so the text field stays open while they type.
  // A reply from a server built before `why` and `input_key` existed is still shown.
  const [other, setOther] = useState<Set<string>>(
    () => new Set(questions.filter((q) => allowsOtherAnswer(q) && q.options.length && q.suggestion && !q.options.includes(q.suggestion)).map((q) => q.id)),
  );
  const set = (id: string, value: string) => onChange({ ...answers, [id]: value });
  const open = questions.filter((question) => !foundAnswer(question));
  const found = questions.filter(foundAnswer);

  function pick(question: SkillPreRunQuestion, option: string) {
    if (option === OTHER) {
      setOther((current) => new Set(current).add(question.id));
      if (question.options.includes(answers[question.id] ?? "")) set(question.id, "");
      return;
    }
    setOther((current) => {
      const next = new Set(current);
      next.delete(question.id);
      return next;
    });
    set(question.id, option);
  }

  function renderQuestion(question: SkillPreRunQuestion, number: number) {
    const answer = answers[question.id] ?? "";
    const ownWords = other.has(question.id) || (!question.options.length && allowsOtherAnswer(question));
    const picked = (option: string) => !ownWords && answer === option;
    return (
      <li key={question.id} className="grid gap-2 rounded-xl border border-hairline bg-white px-4 py-3.5" data-question-id={question.id}>
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#f4f4f5] text-[11px] font-semibold tabular-nums text-[#3f3f46]" aria-hidden>
            {number}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-medium leading-6 text-[#111]" id={`pre-run-${question.id}`}>
              {question.question}
            </p>
            {(question.why ?? []).map((line) => (
              <p key={line} className="text-[12px] leading-5 text-muted">
                {line}
              </p>
            ))}
          </div>
        </div>
        {question.options.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pl-8" role="group" aria-labelledby={`pre-run-${question.id}`}>
            {question.options.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={picked(option)}
                onClick={() => pick(question, option)}
                className={`rounded-full border px-3 py-1 text-[13px] ${picked(option) ? "border-[#18181b] bg-[#18181b] text-white" : "border-hairline bg-white text-[#3f3f46] hover:bg-[#f4f4f5]"}`}
              >
                {option}
              </button>
            ))}
            {allowsOtherAnswer(question) && (
              <button
                type="button"
                aria-pressed={ownWords}
                onClick={() => pick(question, OTHER)}
                className={`rounded-full border px-3 py-1 text-[13px] ${ownWords ? "border-[#18181b] bg-[#18181b] text-white" : "border-dashed border-hairline bg-white text-[#3f3f46] hover:bg-[#f4f4f5]"}`}
              >
                Other…
              </button>
            )}
          </div>
        )}
        {ownWords && (
          <textarea
            aria-label={question.question}
            value={answer}
            autoFocus={other.has(question.id) && !answer}
            onChange={(event) => set(question.id, event.target.value)}
            rows={1}
            placeholder={question.options.length ? "Your own answer" : "Your answer, or leave blank"}
            className="ml-8 rounded-lg border border-hairline bg-white px-2.5 py-1.5 text-[13px]"
          />
        )}
        {question.source && (
          <p className="pl-8 text-[11.5px] text-[#027a48]">
            Found in {question.source}
            {answer.trim() && answer.trim() !== question.suggestion.trim() ? " · changed" : ""}
          </p>
        )}
      </li>
    );
  }

  return (
    <>
        {note && <p role="status" className="rounded-lg border border-[#f5e6c8] bg-[#fffaeb] px-3 py-2 text-[12px] text-[#7a4b12]">{note}</p>}
        {open.length > 0 && (
          <section aria-label="Questions for you">
            <ol className="grid gap-2.5">{open.map((question, index) => renderQuestion(question, index + 1))}</ol>
          </section>
        )}
        {found.length > 0 && (
          <section aria-label="Answered from your documents">
            <h3 className="mb-2 flex items-center gap-2 text-[12px] font-semibold text-[#111]">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#ecfdf3] text-[#027a48]" aria-hidden>
                <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none">
                  <path d="M6 12.5l4 4 8-9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              Answered from your documents · check or change
            </h3>
            <ol className="grid gap-2.5">{found.map((question, index) => renderQuestion(question, open.length + index + 1))}</ol>
          </section>
        )}
    </>
  );
}
