import type { BenchmarkDashboard, BenchmarkRow } from "@/shared/api/benchmarks";
import { DataTable, fraction } from "./common";
export function RetrievalPanel({ data }: { data: BenchmarkDashboard }) {
  const grouped = new Map<string, BenchmarkRow>();
  for (const r of data.retrieval.filter((r) => r.headline)) {
    const key = String(r.k);
    const row = grouped.get(key) ?? { k: r.k, recall_numerator: 0, recall_denominator: 0 };
    row.recall_numerator = Number(row.recall_numerator) + Number(r.recall_numerator);
    row.recall_denominator = Number(row.recall_denominator) + Number(r.recall_denominator);
    grouped.set(key, row);
  }
  const rows: BenchmarkRow[] = [...grouped.values()]
    .toSorted((a, b) => Number(a.k) - Number(b.k))
    .map((r) => ({ ...r, rate: fraction(r, "recall") }));
  return (
    <section>
      <h2>Retrieval</h2>
      <p>
        Recall denominators include scored answerable predictions and repeats. Rank inspection counts questions; missing
        branch ranks remain no data.
      </p>
      <svg
        role="img"
        aria-label="Recall at k; counts in the table below"
        viewBox="0 0 500 100"
        className="w-full h-24 text-brand"
      >
        <line x1="0" x2="500" y1="10" y2="10" stroke="currentColor" strokeDasharray="4" />
        {rows
          .filter((r) => Number(r.recall_denominator) > 0)
          .map((r, i) => (
            <circle
              key={i}
              cx={20 + Number(r.k) * 45}
              cy={95 - (90 * Number(r.recall_numerator)) / Number(r.recall_denominator)}
              r="3"
              fill="currentColor"
            />
          ))}
      </svg>
      <DataTable
        caption="Recall at k · numerator and n"
        rows={rows}
        columns={["k", "rate", "recall_numerator", "recall_denominator"]}
      />
      <DataTable
        caption="Gold rank inspection"
        rows={data.questions.filter((r) => r.arm === "retrieval")}
        columns={["question_id", "source", "page", "gold_rank", "keyword_rank", "vector_rank", "category"]}
      />
    </section>
  );
}
