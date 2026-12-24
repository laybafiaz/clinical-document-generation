import type { BenchmarkRow } from "@/shared/api/benchmarks";
import { DataTable } from "./common";
export function TargetsTable({ rows }: { rows: BenchmarkRow[] }) {
  return (
    <section>
      <h3>Proposed goals · latest scheduled results</h3>
      <DataTable
        caption="Scheduled targets independent of manual runs"
        rows={rows}
        columns={["arm", "metric", "actual_value", "numerator", "denominator", "target_value", "direction", "outcome"]}
      />
    </section>
  );
}
