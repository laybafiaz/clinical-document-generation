import type { BenchmarkRow } from "@/shared/api/benchmarks";
import { fraction, value } from "./common";
export function ScoreCards({ rows }: { rows: BenchmarkRow[] }) {
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      {["oracle", "retrieval", "production"].map((arm) => {
        const row = rows.find((r) => r.arm === arm) ?? {};
        return (
          <article className="rounded-lg border border-border-default bg-surface-base p-4" key={arm}>
            <h3 className="font-semibold capitalize">{arm}</h3>
            <p>
              n={value(row.n)}; errors/total {value(row.errors)}/{value(row.total)}
            </p>
            <p>Accuracy: {fraction(row, "correct")}</p>
            <p>ANLS: {fraction(row, "mean_anls")}</p>
            <p>Answer pass: {fraction(row, "answer_pass")}</p>
            {arm === "retrieval" && (
              <>
                <p>Recall@5: {fraction(row, "recall_at_5")}</p>
                <p>MRR: {fraction(row, "mrr")}</p>
              </>
            )}
            <p>Unanswerable pass: {fraction(row, "unanswerable_pass")}</p>
            <p>Parse failure share: {fraction(row, "parse_failure_share")}</p>
            {arm === "production" && (
              <>
                <p>
                  Wrong checked numbers:{" "}
                  {typeof row.n === "number" && row.n > 0 && row.number_audit_n === row.n
                    ? value(row.wrong_numbers_shown)
                    : "unknown"}
                </p>
                <p>
                  audit {value(row.number_audit_n)}/{value(row.n)}; checked tokens {value(row.checked_numbers)}
                </p>
              </>
            )}
            <h4 className="font-semibold mt-3">Proposed questions</h4>
            <p>
              n={value(row.proposed_n)}; errors/total {value(row.proposed_errors)}/{value(row.proposed_total)}
            </p>
            <p>Accuracy: {fraction(row, "proposed_correct")}</p>
            <p>ANLS: {fraction(row, "proposed_mean_anls")}</p>
            <p>Answer pass: {fraction(row, "proposed_answer_pass")}</p>
            {arm === "retrieval" && (
              <>
                <p>Recall@5: {fraction(row, "proposed_recall_at_5")}</p>
                <p>MRR: {fraction(row, "proposed_mrr")}</p>
              </>
            )}
            <p>Unanswerable pass: {fraction(row, "proposed_unanswerable_pass")}</p>
            <p>Parse failure share: {fraction(row, "proposed_parse_failure_share")}</p>
          </article>
        );
      })}
    </div>
  );
}
function TrendPlot({
  rows,
  arm,
  metric,
  target,
}: {
  rows: BenchmarkRow[];
  arm: string;
  metric: string;
  target?: number;
}) {
  const dates = rows.map((r) => Date.parse(String(r.started_at))).filter(Number.isFinite);
  const min = Math.min(...dates),
    max = Math.max(...dates);
  return (
    <div>
      <p>
        {arm} · {metric.replaceAll("_", " ")}
        {target !== undefined ? ` · proposed goal ${target * 100}%` : ""}
      </p>
      <svg
        role="img"
        aria-label={`${arm} ${metric} trend; values in table below`}
        viewBox="0 0 500 100"
        className="w-full h-24 text-brand"
      >
        {target !== undefined && (
          <line x1="0" x2="500" y1={95 - 90 * target} y2={95 - 90 * target} stroke="currentColor" strokeDasharray="4" />
        )}
        {rows.map((r, i) => {
          const n = r[metric + "_numerator"],
            d = r[metric + "_denominator"];
          const date = Date.parse(String(r.started_at));
          return typeof n === "number" && typeof d === "number" && d > 0 && Number.isFinite(date) ? (
            <circle
              key={i}
              cx={20 + (460 * (date - min)) / Math.max(1, max - min)}
              cy={95 - (90 * n) / d}
              r="3"
              fill="currentColor"
            />
          ) : null;
        })}
      </svg>
    </div>
  );
}
export function Trends({ rows, scoped = false }: { rows: BenchmarkRow[]; scoped?: boolean }) {
  return (
    <section>
      <h3>{scoped ? "SME slice trends" : "Headline trends"} · weighted counts</h3>
      {["oracle", "retrieval", "production"].map((arm) => {
        const points = rows
          .filter((r) => r.arm === arm)
          .toSorted((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
        const metrics =
          arm === "production"
            ? ["answer_pass"]
            : arm === "retrieval"
              ? ["mean_anls", "correct", "recall_at_5"]
              : ["mean_anls", "correct"];
        return (
          <div key={arm}>
            <h4>{arm}</h4>
            {metrics.map((metric) => (
              <TrendPlot
                key={metric}
                rows={points}
                arm={arm}
                metric={metric}
                target={
                  metric === "mean_anls"
                    ? arm === "oracle"
                      ? 0.95
                      : 0.85
                    : metric === "recall_at_5"
                      ? 0.9
                      : metric === "answer_pass"
                        ? 0.85
                        : undefined
                }
              />
            ))}
            <table className="text-13">
              <caption>
                {arm} {scoped ? "scoped " : ""}trend table
              </caption>
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  {metrics.map((metric) => (
                    <th key={metric} scope="col">
                      {metric.replaceAll("_", " ")} and n
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {points.map((r, i) => (
                  <tr key={i}>
                    <td>{value(r.started_at)}</td>
                    {metrics.map((metric) => (
                      <td key={metric}>{fraction(r, metric)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}
