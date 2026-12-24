"use client";

import type { ReactNode } from "react";
import { STATUS_LABELS, unitBody } from "@/lib/sampleRun";
import {
  contextDifferences,
  type DiffPart,
  type ExampleRow,
  type RunContext,
  type SectionRow,
  type SectionState,
} from "@/components/skillCompare";

const STATE_LABELS: Readonly<Record<SectionState, string>> = { changed: "Changed", unchanged: "Unchanged", added: "Only in the right document", removed: "Only in the left document" };

const TINT = { added: "bg-[#efe6ff]", removed: "bg-[#fee4e2] line-through decoration-[#b42318]/50", same: "" } as const;

// The paragraphs of a diff, what the right side added shaded purple and what it removed struck through.
export function Diff({ parts, empty }: { parts: readonly DiffPart[]; empty: string }) {
  if (!parts.length) return <p className="text-[12.5px] text-faint">{empty}</p>;
  return (
    <div className="grid gap-1.5">
      {parts.map((part, index) => (
        <p key={index} className={`whitespace-pre-wrap rounded-md px-2 py-1 text-[12.5px] leading-5 text-[#1a1a1a] ${TINT[part.kind]}`}>
          <span className="sr-only">{part.kind === "added" ? "Added: " : part.kind === "removed" ? "Removed: " : ""}</span>
          {part.text}
        </p>
      ))}
    </div>
  );
}

function Chip({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "change" }) {
  return (
    <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${tone === "change" ? "bg-[#efe6ff] text-[#5b21b6]" : "bg-[#f4f4f5] text-[#3f3f46]"}`}>{children}</span>
  );
}

function Line({ label, values }: { label: string; values: readonly string[] }) {
  if (!values.length) return null;
  return (
    <p className="text-[12px] leading-5 text-[#3f3f46]">
      <span className="font-medium">{label}</span> {values.join("; ")}
    </p>
  );
}

// One section of two documents: its status change, why it changed, the citations gained and lost, the sources each
// side drew on, and the paragraphs that differ. A section that did not change is collapsed.
function SectionCard({ row }: { row: SectionRow }) {
  const statusChange = row.statusChange ? `${STATUS_LABELS[row.statusChange.from]} to ${STATUS_LABELS[row.statusChange.to]}` : "";
  const status = row.right ? STATUS_LABELS[row.right.status] : row.left ? STATUS_LABELS[row.left.status] : "";
  return (
    <details open={row.state !== "unchanged"} className="border-b border-hairline px-5 py-3" data-section={row.sectionId} data-state={row.state}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-[13px] font-medium text-ink">
        <span>{row.heading}</span>
        <Chip tone={row.state === "unchanged" ? "plain" : "change"}>{STATE_LABELS[row.state]}</Chip>
        <Chip>{status}</Chip>
        {statusChange && <Chip tone="change">{statusChange}</Chip>}
      </summary>
      <div className="mt-2 grid gap-1.5">
        {row.reasons.length > 0 && (
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#3f3f46]">Why it changed</p>
            <ul className="list-disc pl-5 text-[12px] leading-5 text-[#3f3f46]">
              {row.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
        <Line label="Citations added:" values={row.citations.added} />
        <Line label="Citations removed:" values={row.citations.removed} />
        <Line label="Sources, left:" values={row.sourcesLeft} />
        <Line label="Sources, right:" values={row.sourcesRight} />
        <Diff parts={row.diff} empty={row.right ? unitBody(row.right).replace(/^_|_$/g, "") : ""} />
      </div>
    </details>
  );
}

export function SectionsView({ rows, runReasons = [] }: { rows: readonly SectionRow[]; runReasons?: readonly string[] }) {
  const changed = rows.filter((row) => row.state !== "unchanged").length;
  return (
    <div>
      <p className="border-b border-hairline px-5 py-2 text-[12px] text-muted" aria-live="polite">
        {rows.length} section{rows.length === 1 ? "" : "s"}, {changed} changed. Sections are matched by their id, not by where they sit in the document.
      </p>
      {runReasons.length > 0 && (
        <div className="border-b border-hairline px-5 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#3f3f46]">What changed for the whole run</p>
          <ul className="list-disc pl-5 text-[12px] leading-5 text-[#3f3f46]">
            {runReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {rows.map((row) => (
        <SectionCard key={row.sectionId} row={row} />
      ))}
    </div>
  );
}

const MATCH_LABELS = { matched: "Found in the document", missing: "Not in the document", extra: "Not in the output example" } as const;

// A test document against the skill's output example: each section of the example against the document's section of
// the same heading, the paragraphs that differ, and the sections only one of them has.
export function ExampleView({ rows, file }: { rows: readonly ExampleRow[]; file: string }) {
  const matched = rows.filter((row) => row.match === "matched").length;
  return (
    <div>
      <p className="border-b border-hairline px-5 py-2 text-[12px] text-muted" aria-live="polite">
        {matched} of {rows.filter((row) => row.example).length} sections of {file} are in the document. Headings are matched the way the Word export matches
        a template&apos;s. Shaded text is in the document and not in the example; struck text is in the example and not in the document.
      </p>
      {rows.map((row, index) => (
        <details key={`${row.heading}-${index}`} open={row.match !== "matched" || row.diff.some((part) => part.kind !== "same")} className="border-b border-hairline px-5 py-3" data-match={row.match}>
          <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-[13px] font-medium text-ink">
            <span>{row.heading}</span>
            <Chip tone={row.match === "matched" ? "plain" : "change"}>{MATCH_LABELS[row.match]}</Chip>
            {row.unit && <Chip>{STATUS_LABELS[row.unit.status]}</Chip>}
          </summary>
          <div className="mt-2">
            {row.match === "matched" ? <Diff parts={row.diff} empty="Neither has text under this heading." /> : null}
            {row.match === "missing" && <Diff parts={row.diff.length ? row.diff : (row.example?.text ? [{ kind: "removed", text: row.example.text }] : [])} empty="The example has no text under this heading." />}
            {row.match === "extra" && row.unit && <Diff parts={[{ kind: "added", text: unitBody(row.unit).replace(/^_|_$/g, "") }]} empty="" />}
          </div>
        </details>
      ))}
    </div>
  );
}

const DIFFERS = <span className="ml-1.5 rounded-full bg-[#efe6ff] px-1.5 py-px text-[10px] font-medium text-[#5b21b6]">Differs</span>;

const pairs = (record: Readonly<Record<string, string>>): string =>
  Object.entries(record)
    .map(([key, value]) => `${key}: ${value}`)
    .join("; ");

// What one document was run with: the skill version it was written for, the prompt version, the answers and structuring
// answers, the input files and the choice among them, and the model. A field that differs from the other side is marked.
export function RunContextCard({ side, context, other }: { side: string; context: RunContext; other?: RunContext }) {
  const differing = other ? contextDifferences(context, other) : new Set<keyof RunContext>();
  const rows: [keyof RunContext, string, string][] = [
    ["skillVersion", "Skill version", context.skillVersion],
    ["promptVersion", "Prompt version", context.promptVersion],
    ["model", "Model", context.model],
    ["answers", "Answers", pairs(context.answers)],
    ["structuringAnswers", "Structuring answers", pairs(context.structuringAnswers)],
    ["inputFiles", "Input files", context.inputFiles.join(", ")],
    ["selection", "Files chosen", context.selection.join(", ")],
    ["testCase", "Test case", context.testCase],
  ];
  return (
    <details className="min-w-0 flex-1 border-hairline px-5 py-2" aria-label={`${side} run context`}>
      <summary className="cursor-pointer text-[12px] font-medium text-ink">
        {side}: run by {context.author}
        {context.skillVersion ? `, skill ${context.skillVersion}` : ""}
      </summary>
      <dl className="mt-1 grid gap-x-3 gap-y-1 text-[12px] leading-5 sm:grid-cols-[9rem_1fr]">
        {rows.map(([key, label, value]) => (
          <div key={key} className="contents">
            <dt className="font-medium text-[#3f3f46]">
              {label}
              {differing.has(key) && DIFFERS}
            </dt>
            <dd className="whitespace-pre-wrap break-words text-[#1a1a1a]">{value || "None recorded"}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
