import type { BenchmarkRow } from "@/shared/api/benchmarks";
export function value(v: BenchmarkRow[string] | undefined): string {
  return v === null || v === undefined ? "no data" : String(v);
}
export function fraction(row: BenchmarkRow, metric: string): string {
  const n = row[metric + "_numerator"],
    d = row[metric + "_denominator"];
  return typeof n === "number" && typeof d === "number" && d > 0
    ? `${((100 * n) / d).toFixed(1)}% (n=${d}; ${n}/${d})`
    : `no data (n=${value(d)})`;
}
const LABELS: Record<string, string> = {
  question_id: "Question",
  written_at: "Written",
  reviewed_at: "Reviewed",
};
export function label(key: string): string {
  const text = LABELS[key] ?? key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function cell(row: BenchmarkRow, key: string): string {
  if (["rate", "share", "headline_share", "recall"].includes(key)) {
    const denominator = row[key + "_denominator"] ?? row.denominator;
    const number = row[key];
    return `${typeof number === "number" ? (100 * number).toFixed(1) + "%" : "no data"} (n=${value(denominator)})`;
  }
  if (key === "actual_value" && row.metric !== "wrong_numbers_shown")
    return `${typeof row[key] === "number" ? (100 * Number(row[key])).toFixed(1) + "%" : "no data"} (n=${value(row.denominator)})`;
  return value(row[key]);
}
export function DataTable({ caption, rows, columns }: { caption: string; rows: BenchmarkRow[]; columns: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-13">
        <caption className="text-left font-semibold py-3">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th className="border-b border-border-default p-2" key={c} scope="col">
                {label(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td className="border-b border-border-default p-2" key={c}>
                  {cell(r, c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="text-text-secondary">no data</p>}
    </div>
  );
}
export function sourceLink(row: BenchmarkRow): string | null {
  return typeof row.doc_id === "string" && typeof row.page === "number"
    ? `/knowledge/sources/${encodeURIComponent(row.doc_id)}?page=${row.page}`
    : null;
}
export function SourceLinks({ rows }: { rows: BenchmarkRow[] }) {
  return (
    <ul>
      {rows
        .filter((r) => sourceLink(r))
        .map((r, i) => (
          <li key={i}>
            <a className="text-brand" href={sourceLink(r)!}>
              Source page {value(r.page)} · {value(r.question_id)}
            </a>
          </li>
        ))}
    </ul>
  );
}
