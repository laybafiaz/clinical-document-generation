"use client";

import { useState, type ReactNode } from "react";
import type { Plan } from "@/shared/api/plan";
import type { StepTotals } from "@/shared/api/agentActivity";
import {
  LEGEND,
  orchestrationView,
  plural,
  toolLabel,
  type NeedView,
  type OrchestrationView as View,
  type SectionView,
  type SubAgentView,
} from "./viewModel";
import { duration, liveView, sectionLabel, type LiveState, type LiveSubAgent, type LiveView, type SectionLive } from "./live";
import { ActivityLog, LiveBadge, runWords } from "./LiveActivity";

// "How this document is built": the orchestration skill, the document agent it builds, that agent's sub-agents
// and the sections each one writes, top-down, drawn from the agents' own plan (POST /plan). Every fact is text;
// colour only repeats it. A table view lists the same sections, one row each, for a screen reader or a quick scan.
// Given a live state (live.ts), it also shows the agents working: the sub-agent writing now, each section's status,
// an activity log and, once a run reports them, each sub-agent's calls, time and failures.

type Mode = "tree" | "table";

const KIND_LABELS: Record<SectionView["kind"], string> = {
  evidence: "evidence",
  extract: "extract",
  input: "input",
  fixed: "fixed",
};

function Connector({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center py-1" aria-hidden>
      <span className="h-5 w-px bg-border-strong" />
      {label ? <span className="font-mono text-[10px] uppercase tracking-wide text-faint">{label}</span> : null}
      <svg width="10" height="6" viewBox="0 0 10 6" className="text-border-strong">
        <path d="M0 0 L5 6 L10 0" fill="currentColor" />
      </svg>
    </div>
  );
}

function Badge({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "accent" | "warn" | "ok" }) {
  const tones = {
    plain: "border-hairline bg-chrome text-ink",
    accent: "border-[#d9ccff] bg-[#f3eeff] text-[#5529e0]",
    warn: "border-[#f5d0a9] bg-[#fff6ec] text-status-validation",
    ok: "border-[#b7e4c7] bg-[#ecfdf3] text-status-filled",
  } as const;
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-[1px] font-mono text-[10.5px] ${tones[tone]}`}>
      {children}
    </span>
  );
}

function ToolChips({ tools }: { tools: string[] }) {
  if (!tools.length) return <span className="text-[11.5px] text-muted">No tools</span>;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Tools">
      {tools.map((tool) => (
        <li key={tool}>
          <Badge>tool: {toolLabel(tool)}</Badge>
        </li>
      ))}
    </ul>
  );
}

// A section no generation of this document has named yet: a partial run that leaves it out. The tree and the table
// both say so, so its state is never left to the absence of a badge.
const NOT_IN_RUN = "Not in this run";

function SectionItem({ section, live, status }: { section: SectionView; live?: SectionLive; status?: LiveView["status"] }) {
  return (
    <li
      className={`rounded-lg border px-3 py-2 ${live?.state === "writing" ? "border-[#b9a3ff] bg-[#faf8ff]" : "border-hairline bg-surface"}`}
      data-live={live?.state}
    >
      <p className="text-[12.5px] font-semibold text-ink">
        <span className="mr-1 font-mono text-[11px] text-muted">{section.position}.</span>
        {section.heading}
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        {status ? <LiveBadge section={live} label={live ? sectionLabel(live, status) : NOT_IN_RUN} /> : null}
        <Badge>kind: {KIND_LABELS[section.kind]}</Badge>
        {section.subSkill ? <Badge tone="accent">sub-skill {section.subSkill}</Badge> : null}
        {section.missingKeys.length ? (
          <Badge tone="warn">needs from you: {section.missingKeys.join(", ")} (missing)</Badge>
        ) : section.needsKeys.length ? (
          <Badge tone="ok">needs from you: {section.needsKeys.join(", ")} (supplied)</Badge>
        ) : null}
      </div>
      {section.condition ? <p className="mt-1 text-[11.5px] leading-5 text-ink">{section.condition}</p> : null}
      <p className="mt-1 text-[11.5px] text-muted">
        {plural(section.sourceCount, "source")}
        {section.checker ? ` · checked by ${section.checker}` : " · not checked"}
      </p>
    </li>
  );
}

function LiveTotals({ sub, live }: { sub: SubAgentView; live: LiveSubAgent }) {
  if (live.totals) {
    const { calls, elapsedMs, failures } = live.totals;
    return (
      <p className="mt-2 text-[11.5px] text-ink">
        This run: {plural(calls, "call")} · {duration(elapsedMs)} · {plural(failures, "failure")}
      </p>
    );
  }
  const parts: string[] = [];
  if (sub.writes.length) parts.push(`${live.done} of ${sub.writes.length} written`);
  if (live.failures) parts.push(plural(live.failures, "failure"));
  return parts.length ? <p className="mt-2 text-[11.5px] text-ink">{parts.join(" · ")}</p> : null;
}

function SubAgentCard({
  sub,
  live,
  sections,
  status,
}: {
  sub: SubAgentView;
  live?: LiveSubAgent;
  sections?: LiveView["sections"];
  status?: LiveView["status"];
}) {
  const headingId = `orch-sub-${sub.name}`;
  const active = Boolean(live?.writing.length);
  return (
    <li className="flex min-w-[220px] flex-1 flex-col">
      <div className="flex justify-center" aria-hidden>
        <span className="h-4 w-px bg-border-strong" />
      </div>
      <article
        aria-labelledby={headingId}
        aria-current={active ? "step" : undefined}
        className={`flex flex-1 flex-col rounded-xl border bg-white p-3 shadow-[0_1px_4px_rgba(11,37,69,0.05)] ${
          active ? "border-[#6b38fb] ring-2 ring-[#d9ccff]" : "border-hairline"
        }`}
      >
        <p className="eyebrow">Sub-agent{sub.optional ? " (optional)" : ""}</p>
        <h4 id={headingId} className="mt-0.5 font-mono text-[13px] font-semibold text-ink">
          {sub.name}
        </h4>
        {active && live ? (
          <p className="mt-1 text-[12px] font-semibold text-[#5529e0]">
            Writing {live.writing.map((section) => `${section.position}. ${section.heading}`).join(", ")}
          </p>
        ) : null}
        <p className="mt-1 text-[12px] leading-5 text-muted">{sub.role}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {sub.usesModel ? <Badge tone="accent">uses a model</Badge> : <Badge>no model</Badge>}
        </div>
        <div className="mt-2">
          <ToolChips tools={sub.tools} />
        </div>
        <div className="mt-3 border-t border-hairline pt-2">
          {sub.writes.length ? (
            <>
              <p className="text-[11px] font-medium text-muted">Writes {plural(sub.writes.length, "section")}</p>
              <ol className="mt-1.5 flex flex-col gap-1.5" aria-label={`Sections ${sub.name} writes`}>
                {sub.writes.map((section) => (
                  <SectionItem key={section.id} section={section} live={sections?.[section.id]} status={status} />
                ))}
              </ol>
            </>
          ) : (
            <p className="text-[11.5px] text-muted">Writes no section.</p>
          )}
          {sub.checks ? <p className="mt-2 text-[11.5px] text-ink">Checks {plural(sub.checks, "section")}.</p> : null}
          {live ? <LiveTotals sub={sub} live={live} /> : null}
        </div>
      </article>
    </li>
  );
}

function Tree({ view, live }: { view: View; live: LiveView | null }) {
  return (
    <div className="flex flex-col items-stretch">
      <div className="mx-auto w-full max-w-[460px] rounded-xl border border-hairline bg-white p-3 text-center">
        <p className="eyebrow">Orchestration skill</p>
        <h3 className="mt-0.5 font-mono text-[13.5px] font-semibold text-ink">{view.skill.label}</h3>
        <p className="mt-0.5 text-[11.5px] text-muted">
          Skill {view.skill.id}, version {view.skill.rev}
        </p>
      </div>
      <Connector label="builds" />
      <div className="mx-auto w-full max-w-[460px] rounded-xl border border-[#d9ccff] bg-[#faf8ff] p-3 text-center">
        <p className="eyebrow">Document agent (orchestrator)</p>
        <h3 className="mt-0.5 font-mono text-[13.5px] font-semibold text-ink">{view.agent.name}</h3>
        <p className="mt-1 text-[12px] leading-5 text-ink">{view.agent.description}</p>
        <p className="mt-1 text-[11px] text-muted">
          Role: {view.agent.role} · runs on the {view.agent.app} app · type {view.agent.documentType}
        </p>
      </div>
      <Connector label="sends each section to" />
      <h3 className="sr-only">Sub-agents</h3>
      <ul className="relative flex flex-wrap gap-3 border-t border-border-strong pt-0" aria-label="Sub-agents">
        {view.subAgents.map((sub) => (
          <SubAgentCard key={sub.name} sub={sub} live={live?.subAgents[sub.name]} sections={live?.sections} status={live?.status} />
        ))}
      </ul>
    </div>
  );
}

function SectionTable({ view, live }: { view: View; live: LiveView | null }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-hairline bg-white">
      <table className="w-full border-collapse text-left text-[12px]">
        <caption className="px-3 py-2 text-left text-[12px] font-medium text-muted">
          Each section in outline order, the sub-agent that writes it and the one that checks it
        </caption>
        <thead className="bg-chrome text-[11px] uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-3 py-2">#</th>
            <th scope="col" className="px-3 py-2">Section</th>
            {live ? <th scope="col" className="px-3 py-2">Live status</th> : null}
            <th scope="col" className="px-3 py-2">Kind</th>
            <th scope="col" className="px-3 py-2">Written by</th>
            <th scope="col" className="px-3 py-2">Checked by</th>
            <th scope="col" className="px-3 py-2">Sub-skill</th>
            <th scope="col" className="px-3 py-2">Condition</th>
            <th scope="col" className="px-3 py-2">Sources</th>
            <th scope="col" className="px-3 py-2">Needs from you</th>
          </tr>
        </thead>
        <tbody>
          {view.sections.map((section) => (
            <tr key={section.id} className="border-t border-hairline align-top">
              <td className="px-3 py-2 font-mono text-muted">{section.position}</td>
              <th scope="row" className="px-3 py-2 font-medium text-ink">{section.heading}</th>
              {live ? <td className="px-3 py-2">{liveCell(live.sections[section.id], live.status)}</td> : null}
              <td className="px-3 py-2">{KIND_LABELS[section.kind]}</td>
              <td className="px-3 py-2 font-mono">{section.writer}</td>
              <td className="px-3 py-2 font-mono">{section.checker ?? "none"}</td>
              <td className="px-3 py-2 font-mono">{section.subSkill ?? "none"}</td>
              <td className="px-3 py-2">{section.condition ?? "Always"}</td>
              <td className="px-3 py-2">{section.sourceCount}</td>
              <td className="px-3 py-2">
                {section.needsKeys.length
                  ? section.needsKeys
                      .map((key) => `${key} (${section.missingKeys.includes(key) ? "missing" : "supplied"})`)
                      .join(", ")
                  : "Nothing"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function liveCell(section: SectionLive | undefined, status: LiveView["status"]): string {
  if (!section) return NOT_IN_RUN;
  const label = sectionLabel(section, status);
  if (section.state === "done") return `${label} (${section.agent})`;
  if (section.state === "failed") return `${label} (${[section.agent, section.code].filter(Boolean).join(", ")})`;
  return label;
}

// The run in one line: "Running: 2 of 4 sections done · writing 3. Background (evidence_writer)".
function runLine(live: LiveView): string {
  const progress = `${runWords(live.status)}: ${live.done} of ${plural(live.total, "section")} done`;
  if (live.writing) {
    return `${progress} · writing ${live.writing.section.position}. ${live.writing.section.heading} (${live.writing.writer})`;
  }
  return live.writingId ? `${progress} · writing ${live.writingId}` : progress;
}

function RunTotals({ live, view }: { live: LiveView; view: View }) {
  if (live.status !== "done" && live.status !== "stopped") return null;
  const rows: Array<readonly [string, StepTotals]> = [
    ...view.subAgents.flatMap((sub) => {
      const step = live.subAgents[sub.name]?.totals;
      return step ? [[sub.name, step] as const] : [];
    }),
    ...Object.entries(live.otherTotals),
  ];
  if (!rows.length) return null;
  return (
    <section aria-labelledby="orch-totals" className="rounded-xl border border-hairline bg-white p-4">
      <h3 id="orch-totals" className="text-[14px] font-semibold text-ink">
        What each sub-agent did this run
      </h3>
      <ul className="mt-2 flex flex-col gap-1 text-[12px] leading-5 text-ink">
        {rows.map(([name, step]) => (
          <li key={name}>
            <span className="font-mono font-semibold">{name}</span>: {plural(step.calls, "call")}, {duration(step.elapsedMs)},{" "}
            {plural(step.failures, "failure")}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Needs({ needs }: { needs: NeedView[] }) {
  return (
    <section aria-labelledby="orch-needs" className="rounded-xl border border-hairline bg-white p-4">
      <h3 id="orch-needs" className="text-[14px] font-semibold text-ink">
        What this document needs from you
      </h3>
      {needs.length ? (
        <ul className="mt-2 flex flex-col gap-2">
          {needs.map((need) => (
            <li key={need.key} className="flex flex-wrap items-start gap-2">
              <Badge tone={need.supplied ? "ok" : "warn"}>{need.supplied ? "Supplied" : "Missing"}</Badge>
              <div className="min-w-0">
                <p className="font-mono text-[12.5px] font-semibold text-ink">{need.key}</p>
                <ul className="mt-0.5 list-disc pl-4 text-[12px] leading-5 text-muted">
                  {need.purposes.map((purpose) => (
                    <li key={purpose}>{purpose}</li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[12.5px] text-muted">Nothing. Every section is written from the skill and your sources.</p>
      )}
    </section>
  );
}

export function Legend() {
  return (
    <section aria-labelledby="orch-legend" className="rounded-xl border border-hairline bg-chrome p-4">
      <h3 id="orch-legend" className="text-[14px] font-semibold text-ink">
        What the words mean
      </h3>
      <dl className="mt-2 grid gap-1.5 text-[12.5px] leading-5">
        {LEGEND.map((entry) => (
          <div key={entry.term}>
            <dt className="inline font-semibold text-ink">{entry.term}:</dt>{" "}
            <dd className="inline text-muted">{entry.definition}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function OrchestrationView({
  plan,
  initialMode = "tree",
  live,
}: {
  plan: Plan;
  initialMode?: Mode;
  live?: LiveState;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const view = orchestrationView(plan);
  const { counts } = view;
  const now = live && live.status !== "idle" ? liveView(live, view) : null;
  return (
    <section aria-labelledby="orch-title" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Orchestration</p>
          <h2 id="orch-title" className="mt-1 text-[20px] font-semibold tracking-[-0.01em] text-ink">
            How this document is built
          </h2>
          <p className="mt-1 text-[12.5px] text-muted">
            {plural(counts.sections, "section")} · {plural(counts.subAgents, "sub-agent")} ·{" "}
            {plural(counts.subSkills, "sub-skill")} · {plural(counts.needs, "value")} needed from you
            {counts.unsupplied ? `, ${counts.unsupplied} missing` : ", all supplied"}
          </p>
          {now ? <p className="mt-1 text-[12.5px] font-medium text-ink">{runLine(now)}</p> : null}
        </div>
        <div className="seg" role="group" aria-label="View as">
          <button type="button" className="seg-btn" aria-pressed={mode === "tree"} onClick={() => setMode("tree")}>
            Tree
          </button>
          <button type="button" className="seg-btn" aria-pressed={mode === "table"} onClick={() => setMode("table")}>
            Table
          </button>
        </div>
      </header>
      {mode === "tree" ? <Tree view={view} live={now} /> : <SectionTable view={view} live={now} />}
      {live && live.log.length ? <ActivityLog log={live.log} sections={view.sections} /> : null}
      {now ? <RunTotals live={now} view={view} /> : null}
      <Needs needs={view.needs} />
      <Legend />
    </section>
  );
}
