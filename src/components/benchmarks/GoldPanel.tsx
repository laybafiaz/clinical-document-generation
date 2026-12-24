import type { BenchmarkDashboard } from "@/shared/api/benchmarks";
import { DataTable, SourceLinks, label, value } from "./common";
export function GoldPanel({ data }: { data: BenchmarkDashboard }) {
  return (
    <section>
      <h2>Gold process and coverage</h2>
      <p>
        Historical health snapshots were recorded at run start. Examples prove the workflow and are not quality
        evidence.
      </p>
      <DataTable
        caption="Run-start gold snapshots · trigger and dates"
        rows={data.gold}
        columns={["run_id", "run_date", "dimension", "value", "numerator", "denominator", "rate", "median_days"]}
      />
      <DataTable
        caption="Current gold inventory · independent of trigger and dates"
        rows={data.goldDetail}
        columns={["question_id", "status", "author", "source", "kind", "revision", "written_at", "reviewed_at"]}
      />
      <SourceLinks rows={data.goldDetail} />
      <h3>Current inventory counts</h3>
      {["status", "author", "source", "kind"].map((dimension) => {
        const rows = data.inventoryCounts.filter((r) => r.dimension === dimension);
        const total = rows.reduce((sum, r) => sum + Number(r.n), 0);
        return (
          <div key={dimension}>
            <h4>{label(dimension)}</h4>
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2 text-13">
                <span>
                  {value(r.value)} · n={value(r.n)}
                </span>
                <div
                  aria-hidden="true"
                  className="h-2 bg-brand"
                  style={{ width: `${total ? (Number(r.n) / total) * 100 : 0}%` }}
                />
              </div>
            ))}
          </div>
        );
      })}
      <DataTable
        caption="Current gold counts table"
        rows={data.inventoryCounts}
        columns={["dimension", "value", "n"]}
      />
    </section>
  );
}
