"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BenchmarkFilters, type BenchmarkDashboard } from "@/shared/api/benchmarks";
import { readBenchmarks } from "@/lib/client/benchmarks";
import { BenchmarksEmpty } from "@/components/knowledge/BenchmarksEmpty";
import { SelectField } from "@/components/ui/fields";
import { buttonClass, fieldClass, labelClass } from "@/components/ui/classes";
import { ScoreCards, Trends } from "./ScoreCards";
import { FailureTable } from "./FailureTable";
import { GoldPanel } from "./GoldPanel";
import { RetrievalPanel } from "./RetrievalPanel";
import { TargetsTable } from "./TargetsTable";
import { RunTable, artifactUrl } from "./RunTable";
import { DataTable, fraction, label } from "./common";
export function GalleryFrame({ runId }: { runId: string }) {
  return (
    <iframe
      title="Run evidence gallery"
      sandbox="allow-scripts"
      src={artifactUrl(runId, "gallery.html") + "?view=1"}
      className="w-full h-[640px] border border-border-default rounded-lg"
    />
  );
}
export function DashboardPanels({ data, error }: { data: BenchmarkDashboard | null; error?: string }) {
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading benchmark results…</p>;
  if (!data.configured) return <BenchmarksEmpty />;
  if (!data.available) return <p role="alert">Benchmark results are unavailable. Try again later.</p>;
  const selected = data.selectedRunId;
  const cards = data.scores.filter((r) => (selected ? r.run_id === selected : r.latest_trigger_run));
  return (
    <div className="space-y-6">
      <section>
        <h2>Overview · all headline questions</h2>
        {data.runs.length === 0 && <p>No runs for this trigger. no data</p>}
        <p>Headline: reviewed + example. Proposed and disputed questions are separate.</p>
        <ScoreCards rows={cards} />
        <Trends rows={data.scores} />
        <DataTable
          caption="SME slice · scoped headline counts and rates"
          rows={data.scoped.map((r) => ({
            ...r,
            accuracy: fraction(r, "correct"),
            answer_pass: fraction(r, "answer_pass"),
            mean_anls: fraction(r, "mean_anls"),
            recall_at_5: fraction(r, "recall_at_5"),
          }))}
          columns={[
            "arm",
            "run_id",
            "n",
            "errors",
            "total",
            "accuracy",
            "answer_pass",
            "mean_anls",
            "recall_at_5",
            "correct_numerator",
            "correct_denominator",
            "answer_pass_numerator",
            "answer_pass_denominator",
          ]}
        />
        <Trends rows={data.scoped} scoped />
        <TargetsTable rows={data.targets} />
        <RunTable rows={data.runs} />
      </section>
      <FailureTable data={data} />
      <GoldPanel data={data} />
      <RetrievalPanel data={data} />
      {selected && data.runs.some((r) => r.run_id === selected && r.outputs_uri) && <GalleryFrame runId={selected} />}
    </div>
  );
}
export function BenchmarksView() {
  const params = useSearchParams();
  const query = params.toString();
  const [data, setData] = useState<BenchmarkDashboard | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const parsed = BenchmarkFilters.safeParse(Object.fromEntries(new URLSearchParams(query)));
    if (!parsed.success) {
      queueMicrotask(() => setError("Invalid benchmark filters."));
      return;
    }
    readBenchmarks(parsed.data, controller.signal)
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [query]);
  return (
    <div className="knowledge-page space-y-6">
      <h1>Benchmarks</h1>
      <form
        method="get"
        className="flex flex-wrap gap-3"
        onSubmit={(e) => {
          // An empty control stays out of the query, whether the form is submitted by click or by Enter.
          for (const element of Array.from(e.currentTarget.elements))
            if (["INPUT", "SELECT"].includes(element.tagName) && (element as HTMLInputElement).value === "")
              (element as HTMLInputElement).disabled = true;
        }}
      >
        <label className={labelClass}>
          Trigger
          <SelectField name="trigger" defaultValue={params.get("trigger") ?? "schedule"}>
            <option value="schedule">Scheduled</option>
            <option value="manual">Manual</option>
          </SelectField>
        </label>
        <label className={labelClass}>
          Run
          <SelectField name="runId" defaultValue={params.get("runId") ?? ""}>
            <option value="">Latest</option>
            {data?.runs.map((r) => (
              <option key={String(r.run_id)} value={String(r.run_id)}>
                {String(r.run_id)}
              </option>
            ))}
          </SelectField>
        </label>
        <label className={labelClass}>
          Arm
          <SelectField name="arm" defaultValue={params.get("arm") ?? ""}>
            <option value="">All arms</option>
            {["oracle", "retrieval", "production"].map((a) => (
              <option key={a}>{a}</option>
            ))}
          </SelectField>
        </label>
        {["source", "kind", "status", "author", "from", "to"].map((key) => (
          <label className={labelClass} key={key}>
            {label(key)}
            <input
              className={fieldClass}
              name={key}
              defaultValue={params.get(key) ?? ""}
              type={key === "from" || key === "to" ? "date" : "text"}
            />
          </label>
        ))}
        <button className={buttonClass("primary")} type="submit">
          Apply filters
        </button>
      </form>
      <DashboardPanels data={data} error={error} />
      {data?.nextCursor && (
        <a
          className={buttonClass("secondary")}
          href={`?${new URLSearchParams({ ...Object.fromEntries(params), cursor: data.nextCursor })}`}
        >
          Next runs
        </a>
      )}
    </div>
  );
}
