import type { BenchmarkRow } from "@/shared/api/benchmarks";
import { DataTable } from "./common";
export function artifactUrl(runId: string, path: string): string {
  return `/api/benchmarks/runs/${encodeURIComponent(runId)}/artifacts/${path}`;
}
export function RunTable({ rows }: { rows: BenchmarkRow[] }) {
  return (
    <section>
      <DataTable
        caption="Runs · totals across arms"
        rows={rows}
        columns={["run_id", "label", "started_at", "n", "errors", "total"]}
      />
      <ul>
        {rows
          .filter((r) => r.outputs_uri && typeof r.run_id === "string")
          .map((r) => (
            <li key={String(r.run_id)}>
              {String(r.run_id)} ·{" "}
              <a className="text-brand" href={artifactUrl(String(r.run_id), "gallery.html")}>
                Gallery
              </a>{" "}
              ·{" "}
              <a className="text-brand" href={artifactUrl(String(r.run_id), "report.md")}>
                Report
              </a>
            </li>
          ))}
      </ul>
    </section>
  );
}
