"use client";

import { useState } from "react";
import { QuestionField } from "@/components/questions";
import { backend, type SkillTestRun } from "@/lib/client/backend";
import { changedRows, mappingRows, readSampleUnits, STATUS_LABELS, TEST_CASE_MAX, unitBlock, uploadSourceId, type SampleUnit, type SampleUnitStatus } from "@/lib/sampleRun";
import { pageSections } from "@/lib/render/testDocument";

// The Skill Builder's test document when the document agents write it: the inputs a run can be given, and, per
// section of a document, where its content came from (the source-to-target mapping) with Regenerate for the
// sections chosen.

// Each status's badge colours; the run card in the Builder chat (SkillRunCard.tsx) uses the same ones.
export const STATUS_CLASS: Record<SampleUnitStatus, string> = {
  FILLED_CITED: "bg-[#ecfdf3] text-[#027a48]",
  NEEDS_AUTHOR: "bg-[#fdecea] text-[#b42318]",
  NEEDS_VALIDATION: "bg-[#fffaeb] text-[#b54708]",
  NOT_APPLICABLE: "bg-[#f4f4f5] text-[#3f3f46]",
  NOT_GENERATED: "bg-[#f4f4f5] text-[#71717a]",
};

// The page view's section label (render/testDocument.ts pageSections) for each unit, so a comment on a section of
// the page carries that section's id. A label two units share names neither.
export function sectionIdsByLabel(units: readonly SampleUnit[]): Map<string, string> {
  const seen = new Map<string, string | null>();
  for (const unit of units) {
    const label = pageSections(unitBlock(unit))[0]?.section ?? "";
    if (!label) continue;
    seen.set(label, seen.has(label) ? null : unit.sectionId);
  }
  return new Map([...seen].filter((entry): entry is [string, string] => entry[1] !== null));
}

const answeredCount = (items: readonly { key: string }[], values: Readonly<Record<string, string>>): number =>
  items.filter((item) => (values[item.key] ?? "").trim()).length;

// What the skill asks the document's author, answered for this test run only: its inputs, sent as the request's
// inputs, and its structuring questions, whose answers go to the agents with the test case as the author's
// instructions (server/skills/sample.ts sampleInstructions).
export function SampleInputs({
  testRun,
  answers,
  structuring = {},
  disabled,
  onChange,
  onStructuringChange,
}: {
  testRun: SkillTestRun;
  answers: Record<string, string>;
  // The answers to the structuring questions, by question.
  structuring?: Record<string, string>;
  disabled?: boolean;
  onChange: (answers: Record<string, string>) => void;
  onStructuringChange?: (structuring: Record<string, string>) => void;
}) {
  const questions = testRun.structuring ?? [];
  const total = testRun.inputs.length + questions.length;
  if (!total) return null;
  return (
    <details className="border-b border-hairline px-5 py-3" open>
      <summary className="cursor-pointer text-[13px] font-medium text-ink">
        Test inputs ({answeredCount(testRun.inputs, answers) + answeredCount(questions, structuring)} of {total} answered)
      </summary>
      <p className="mb-3 mt-1 text-[12px] leading-5 text-muted">
        What the skill asks the document&apos;s author, answered for this test run. An input left blank here is asked again when you generate; one left
        blank there leaves the sections it fills for an author, and a condition it decides is tested with the value given.
      </p>
      {testRun.inputs.map((item) => (
        <QuestionField
          key={item.key}
          item={item}
          value={answers[item.key] ?? ""}
          disabled={disabled}
          onChange={(value) => onChange({ ...answers, [item.key]: value })}
        />
      ))}
      {questions.map((item) => (
        <QuestionField
          key={`structuring-${item.key}`}
          item={item}
          value={structuring[item.key] ?? ""}
          disabled={disabled || !onStructuringChange}
          onChange={(value) => onStructuringChange?.({ ...structuring, [item.key]: value })}
        />
      ))}
    </details>
  );
}

// An optional free-text test case for the run, sent to the agents as the author's instructions (at most 4,000
// characters, the contract's limit). A regeneration with none typed reuses the base document's case.
export function SampleTestCase({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (value: string) => void }) {
  return (
    <div className="border-b border-hairline px-5 py-3">
      <label className="grid gap-1 text-[12px] font-medium text-muted" htmlFor="sample-test-case">
        Test case (optional)
        <textarea
          id="sample-test-case"
          className="field w-full font-normal"
          rows={2}
          maxLength={TEST_CASE_MAX}
          value={value}
          disabled={disabled}
          placeholder="A 10 mg tablet for adults, first submission."
          onChange={(event) => onChange(event.target.value.slice(0, TEST_CASE_MAX))}
        />
      </label>
      <p className="mt-1 text-right text-[11px] tabular-nums text-muted" aria-live="polite">
        {value.length.toLocaleString("en-US")} / {TEST_CASE_MAX.toLocaleString("en-US")}
      </p>
    </div>
  );
}

// One test document's sections: status, the sources each drew on with their locators, the declared sources that
// matched none of the run's files, and the agent that wrote it. Sections can be chosen and regenerated; the others
// are kept unchanged in the new document.
export function SampleSectionsPanel({
  iterationId,
  units: rawUnits,
  skillId,
  files = [],
  changed,
  removed,
  sections = [],
  skillWide,
  busy,
  onRegenerate,
}: {
  iterationId: string;
  units: unknown[];
  skillId: string;
  // The skill's files this viewer may see (the detail route already filtered them). A citation of one links to it
  // through the skill file route, which applies the access rules; a citation of any other is shown unlinked.
  files?: { id: string; name: string }[];
  // The sections a skill edit changed since this document, when it is the viewer's latest: the current sections
  // that changed or were added (each regenerated by Regenerate Changed), and the document's sections it removed.
  changed?: string[];
  removed?: string[];
  // The skill's current sections, for the heading of a section added since this document.
  sections?: { id: string; heading: string; kind: string }[];
  skillWide?: string[];
  busy: boolean;
  onRegenerate?: (sectionIds: string[]) => Promise<void>;
}) {
  const units = readSampleUnits(rawUnits);
  const fileIds = new Map(files.map((file) => [uploadSourceId(skillId, file.name), file.id]));
  const rows = mappingRows(units, iterationId, skillId);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const diff = changedRows(units, changed ?? [], removed ?? [], sections);
  const changedHere = diff.request;
  const gone = new Set(diff.removed.map((row) => row.sectionId));

  async function regenerate(ids: string[]) {
    if (!onRegenerate || running || !ids.length) return;
    setRunning(true);
    try {
      await onRegenerate(ids);
      setChosen(new Set());
    } finally {
      setRunning(false);
    }
  }

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mx-auto w-full max-w-[1000px] rounded-lg border border-hairline bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-4 py-3">
        <div>
          <h3 className="text-[14px] font-semibold text-[#111]">Sections and sources</h3>
          <p className="text-[12px] text-muted">Which input documents each section drew on, and where in them.</p>
        </div>
        {onRegenerate && (
          <div className="flex flex-wrap gap-2">
            {changedHere.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || running}
                title={skillWide?.length ? skillWide.join(" ") : undefined}
                onClick={() => void regenerate(changedHere)}
              >
                Regenerate Changed ({changedHere.length})
              </button>
            )}
            <button type="button" className="btn btn-ai" disabled={busy || running || chosen.size === 0} onClick={() => void regenerate([...chosen])}>
              {running ? "Regenerating…" : `Regenerate Selected (${chosen.size})`}
            </button>
          </div>
        )}
      </div>
      {changedHere.length > 0 && (
        <p className="border-b border-hairline bg-[#f5f3ff] px-4 py-2 text-[12px] text-[#5b21b6]">
          {skillWide?.length && changedHere.length >= rows.length
            ? `${skillWide.join(" ")} Every section is affected.`
            : `The skill changed ${changedHere.length} section${changedHere.length === 1 ? "" : "s"} since this document.${skillWide?.length ? ` ${skillWide.join(" ")} Tick any other section to regenerate it too.` : ""}`}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead className="bg-[#fafafa] text-[11px] uppercase tracking-[0.04em] text-muted">
            <tr>
              {onRegenerate && <th className="w-8 px-3 py-2"><span className="sr-only">Regenerate</span></th>}
              <th className="px-3 py-2">Section</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Drew on</th>
              <th className="px-3 py-2">Declared sources matched nothing</th>
              <th className="px-3 py-2">Agent</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.sectionId} className="border-t border-hairline align-top" data-section-id={row.sectionId}>
                {onRegenerate && (
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Regenerate ${row.heading}`}
                      checked={chosen.has(row.sectionId)}
                      disabled={busy || running || gone.has(row.sectionId)}
                      onChange={() => toggle(row.sectionId)}
                    />
                  </td>
                )}
                <td className="px-3 py-2">
                  <p className="font-medium text-[#111]">{row.heading}</p>
                  <p className="text-[11px] text-muted">
                    {row.kind}
                    {changedHere.includes(row.sectionId) ? " · changed" : ""}
                    {gone.has(row.sectionId) ? " · removed from the skill" : ""}
                    {row.kept ? " · kept from an earlier document" : ""}
                  </p>
                </td>
                <td className="px-3 py-2">
                  <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_CLASS[row.status]}`}>
                    {STATUS_LABELS[row.status]}
                  </span>
                  {row.note && <p className="mt-1 max-w-[260px] text-[11px] leading-4 text-muted">{row.note}</p>}
                  {row.hint && <p className="mt-1 max-w-[260px] text-[11px] leading-4 text-[#b54708]">{row.hint}</p>}
                </td>
                <td className="px-3 py-2">
                  {row.citations.length ? (
                    <ul className="grid gap-0.5">
                      {row.citations.map((citation, index) => (
                        <li key={index}>
                          {fileIds.has(citation.sourceId) ? (
                            <a
                              href={backend.skillFileUrl(skillId, fileIds.get(citation.sourceId)!, { view: true })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-medium text-[#111] underline hover:text-[#6b38fb]"
                              title={`Open ${citation.source}`}
                            >
                              {citation.source}
                            </a>
                          ) : (
                            <span className="font-medium text-[#111]">{citation.source}</span>
                          )}
                          {citation.locator ? <span className="text-muted"> · {citation.locator}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-muted">{row.allowed.length ? "No citation" : "No source"}</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {row.unmatched.length ? (
                    <>
                      <p>{row.unmatched.join(", ")}</p>
                      {row.fallback === "all" && <p className="text-[11px] text-muted">Drew on all of this run&apos;s documents instead.</p>}
                      {row.fallback === "none" && <p className="text-[11px] text-muted">Had no source instead.</p>}
                    </>
                  ) : (
                    <span className="text-muted">None</span>
                  )}
                </td>
                <td className="px-3 py-2 text-muted">{row.agent || "—"}</td>
              </tr>
            ))}
            {diff.added.map((row) => (
              <tr key={`added-${row.sectionId}`} className="border-t border-hairline align-top" data-section-id={row.sectionId} data-change="added">
                {onRegenerate && (
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Generate ${row.heading}`}
                      checked={chosen.has(row.sectionId)}
                      disabled={busy || running}
                      onChange={() => toggle(row.sectionId)}
                    />
                  </td>
                )}
                <td className="px-3 py-2">
                  <p className="font-medium text-[#111]">{row.heading}</p>
                  <p className="text-[11px] text-muted">{row.kind} · added to the skill since this document</p>
                </td>
                <td className="px-3 py-2" colSpan={4}>
                  <span className="text-muted">Not in this document yet. Regenerate Changed writes it.</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
