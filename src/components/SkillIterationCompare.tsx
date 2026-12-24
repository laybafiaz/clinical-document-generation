"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ExampleView, RunContextCard, SectionsView } from "@/components/SkillCompareSections";
import { SkillDialog } from "@/components/SkillDialog";
import {
  alignSections,
  alignWithExample,
  canPairTesters,
  comparable,
  compareRole,
  creatorRuns,
  runContext,
  runReasons,
  sectionsComparable,
  testerRuns,
  unitsOf,
} from "@/components/skillCompare";
import { useAuth } from "@/contexts/AuthContext";
import { backend, type SkillExample } from "@/lib/client/backend";
import { documentTitle, type SkillIteration } from "@/lib/skillOptimize";

const RECIPE = [
  { key: "rules", label: "Rules" },
  { key: "guardrails", label: "Guardrails" },
  { key: "criteria", label: "Criteria" },
] as const;

type Mode = "sections" | "text" | "example";
type Pairing = "any" | "testers";

const MODE_LABELS: Readonly<Record<Mode, string>> = { sections: "By section", text: "As text", example: "Against the output example" };

// Compares test documents: by section (aligned by section id, with each side's run context), as text (the model's
// documents, which have no sections, and the skill's recipe), or against the skill's output example. The owner may also
// set a tester's run against their own, the owner's on the left. A tester sees only their own documents, and none of
// the owner-only parts (the pairing, the output example).
export function SkillIterationCompare({
  iterations: all,
  skillId,
  ownerEmail,
  leftId: initialLeft,
  rightId: initialRight,
  onClose,
}: {
  iterations: SkillIteration[];
  // The skill, for its output example; without it the example mode is not offered.
  skillId?: string;
  // The skill's owner. The role is decided from it and the viewer's address; without it nobody is the owner.
  ownerEmail?: string;
  leftId?: string;
  rightId?: string;
  onClose: () => void;
}) {
  const { user: signedIn } = useAuth();
  const user = useMemo(() => (signedIn ? { email: signedIn.email, name: signedIn.name } : undefined), [signedIn]);
  const role = compareRole(ownerEmail, user);
  const iterations = useMemo(() => comparable(all, role, user), [all, role, user]);
  const [pairing, setPairing] = useState<Pairing>("any");
  const [mode, setMode] = useState<Mode | null>(null);
  const [leftId, setLeftId] = useState(() => initialLeft || iterations[0]?.id || "");
  const [rightId, setRightId] = useState(() => initialRight || iterations[iterations.length - 1]?.id || "");
  const paired = pairing === "testers" && canPairTesters(iterations, role);
  const leftChoices = paired ? creatorRuns(iterations) : iterations;
  const rightChoices = paired ? testerRuns(iterations) : iterations;
  const left = leftChoices.find((item) => item.id === leftId) ?? leftChoices[0];
  const right = rightChoices.find((item) => item.id === rightId) ?? rightChoices[rightChoices.length - 1];
  const bySections = sectionsComparable(left, right);
  const wanted = mode ?? (bySections ? "sections" : "text");
  const shown: Mode = wanted === "sections" && !bySections ? "text" : wanted;
  const modes: Mode[] = role === "owner" && skillId ? ["sections", "text", "example"] : ["sections", "text"];

  return (
    <SkillDialog title="Compare iterations" labelledBy="compare-iterations-title" fill compact onClose={onClose}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline px-5 py-2">
        <ModeTabs modes={modes} value={shown} onChange={setMode} />
        {canPairTesters(iterations, role) && <PairingSelect value={pairing} onChange={setPairing} />}
        {shown !== "example" && <DocumentPicker side="Left" all={iterations} choices={leftChoices} value={left?.id ?? ""} onChange={setLeftId} />}
        <DocumentPicker side={shown === "example" ? "Document" : "Right"} all={iterations} choices={rightChoices} value={right?.id ?? ""} onChange={setRightId} />
        {shown === "text" && (
          <p className="ml-auto flex items-center gap-1.5 text-[11px] text-muted">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#efe6ff]" aria-hidden />
            Differs from the other side
          </p>
        )}
      </div>
      {shown === "text" && !bySections && (unitsOf(left).length > 0 || unitsOf(right).length > 0) && (
        <p className="shrink-0 border-b border-hairline px-5 py-2 text-[12px] text-muted" role="status">
          One of these documents was not written as sections, so they are compared as text.
        </p>
      )}
      {shown === "example" ? <ExampleBody skillId={skillId ?? ""} item={right} /> : <Body shown={shown} all={iterations} left={left} right={right} />}
    </SkillDialog>
  );
}

function Body({ shown, all, left, right }: { shown: Mode; all: SkillIteration[]; left?: SkillIteration; right?: SkillIteration }) {
  const sections = shown === "sections" && left && right;
  return (
    <>
      <ContextStrip left={left} right={right} />
      {sections ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <SectionsView rows={alignSections(left, right)} runReasons={runReasons(left, right)} />
        </div>
      ) : (
        <TextBody all={all} left={left} right={right} />
      )}
    </>
  );
}

function ModeTabs({ modes, value, onChange }: { modes: readonly Mode[]; value: Mode; onChange: (mode: Mode) => void }) {
  return (
    <div role="group" aria-label="Compare" className="flex flex-wrap items-center gap-1">
      {modes.map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={mode === value}
          onClick={() => onChange(mode)}
          className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${mode === value ? "bg-[#18181b] text-white" : "bg-[#f4f4f5] text-[#3f3f46]"}`}
        >
          {MODE_LABELS[mode]}
        </button>
      ))}
    </div>
  );
}

// The owner's pairing of a tester's run with their own. One direction: the owner's runs are the left list, the
// testers' the right.
function PairingSelect({ value, onChange }: { value: Pairing; onChange: (pairing: Pairing) => void }) {
  return (
    <label className="flex items-center gap-2 text-[12px] font-medium text-muted">
      Documents
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as Pairing)}
        aria-label="Which documents"
        className="h-8 rounded-lg border border-[#e4e4e7] bg-white px-2 text-[12.5px] font-medium text-[#111] outline-none focus:border-[#c4b5fd]"
      >
        <option value="any">Any two</option>
        <option value="testers">A tester&apos;s run against mine</option>
      </select>
    </label>
  );
}

function ContextStrip({ left, right }: { left?: SkillIteration; right?: SkillIteration }) {
  const a = runContext(left);
  const b = runContext(right);
  return (
    <div className="flex shrink-0 flex-wrap border-b border-hairline bg-[#fafafa]">
      <RunContextCard side="Left" context={a} other={b} />
      <RunContextCard side="Right" context={b} other={a} />
    </div>
  );
}

// The document against the skill's output example, read once when the mode opens.
function ExampleBody({ skillId, item }: { skillId: string; item?: SkillIteration }) {
  const [example, setExample] = useState<SkillExample | null>(null);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let live = true;
    backend
      .skillExample(skillId)
      .then((found) => live && setExample(found))
      .catch((error: unknown) => live && setFailure(error instanceof Error ? error.message : "The output example could not be read."));
    return () => {
      live = false;
    };
  }, [skillId]);
  const units = useMemo(() => unitsOf(item), [item]);
  const rows = useMemo(() => (example ? alignWithExample(units, example.sections) : []), [example, units]);
  let body: ReactNode;
  if (failure) body = <Note tone="error">{failure}</Note>;
  else if (!example) body = <Note>Reading the output example.</Note>;
  else if (!example.sections.length) body = <Note>{example.note}</Note>;
  else if (!units.length) body = <Note>This document was not written as sections, so it cannot be set against the output example by section.</Note>;
  else body = <ExampleView rows={rows} file={example.file?.name ?? "the output example"} />;
  return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{body}</div>;
}

function Note({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <p role={tone === "error" ? "alert" : "status"} className={`px-5 py-3 text-[12.5px] ${tone === "error" ? "text-[#b42318]" : "text-muted"}`}>
      {children}
    </p>
  );
}

// The text compare, as before: the skill's recipe above, each document's text below, a line shaded when the other side
// has no such line. It is the compare of a document the model wrote in one call.
function TextBody({ all, left, right }: { all: SkillIteration[]; left?: SkillIteration; right?: SkillIteration }) {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-[minmax(0,2fr)_minmax(0,3fr)]">
      <Pane label="Skill" title={left ? documentTitle(all, left.id) : ""} className="border-r">
        <Recipe item={left} other={right} />
      </Pane>
      <Pane label="Skill" title={right ? documentTitle(all, right.id) : ""}>
        <Recipe item={right} other={left} />
      </Pane>
      <Pane label="Document" title={left ? documentTitle(all, left.id) : ""} className="border-r border-t">
        <Output item={left} other={right} />
      </Pane>
      <Pane label="Document" title={right ? documentTitle(all, right.id) : ""} className="border-t">
        <Output item={right} other={left} />
      </Pane>
    </div>
  );
}

function DocumentPicker({
  side,
  all,
  choices,
  value,
  onChange,
}: {
  side: "Left" | "Right" | "Document";
  // Every document the viewer may compare, for its number; `choices` are the ones this side may pick.
  all: SkillIteration[];
  choices: SkillIteration[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-[12px] font-medium text-muted">
      <span className="rounded-full bg-[#18181b] px-2 py-0.5 text-[10px] font-semibold text-white">{side}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={`${side} document`}
        className="h-8 rounded-lg border border-[#e4e4e7] bg-white px-2 text-[12.5px] font-medium text-[#111] outline-none focus:border-[#c4b5fd]"
      >
        {choices.map((item) => (
          <option key={item.id} value={item.id}>
            {documentTitle(all, item.id)} · {item.created_at}
          </option>
        ))}
      </select>
    </label>
  );
}

function Pane({ label, title, className = "", children }: { label: string; title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`flex min-h-0 flex-col border-hairline ${className}`}>
      <header className="flex shrink-0 items-baseline gap-2 border-b border-hairline bg-[#fafafa] px-5 py-1.5">
        <span className="eyebrow">{label}</span>
        <span className="truncate text-[12.5px] font-semibold text-[#111]">{title}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    </section>
  );
}

function Recipe({ item, other }: { item?: SkillIteration; other?: SkillIteration }) {
  if (!item) return <p className="px-5 py-3 text-[12.5px] text-muted">Select a document.</p>;
  return (
    <dl className="grid gap-3 px-5 py-3">
      {RECIPE.map(({ key, label }) => {
        const value = (item[key] ?? "").trim();
        const changed = Boolean(other) && value !== (other?.[key] ?? "").trim();
        return (
          <div key={key}>
            <dt className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#3f3f46]">
              {label}
              {changed && <span className="rounded-full bg-[#efe6ff] px-1.5 py-px text-[10px] font-medium normal-case tracking-normal text-[#5b21b6]">Changed</span>}
            </dt>
            <dd
              className={`mt-1 whitespace-pre-wrap rounded-md text-[12.5px] leading-5 ${value ? "text-[#1a1a1a]" : "text-faint"} ${changed && value ? "bg-[#f6f1ff] px-2 py-1" : ""}`}
            >
              {value || "None recorded"}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Output({ item, other }: { item?: SkillIteration; other?: SkillIteration }) {
  const lines = (item?.output || "Select a document.").split("\n");
  const otherLines = new Set((other?.output || "").split("\n"));
  return (
    <pre className="whitespace-pre-wrap px-5 py-3 font-mono text-[12.5px] leading-6 text-[#1a1a1a]">
      {lines.map((line, index) => (
        <span key={index} className={other && line && !otherLines.has(line) ? "bg-[#efe6ff]" : undefined}>
          {line || " "}
          {index < lines.length - 1 ? "\n" : ""}
        </span>
      ))}
    </pre>
  );
}
