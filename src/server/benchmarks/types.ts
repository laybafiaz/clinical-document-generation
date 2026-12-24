import { BenchmarkRow, type BenchmarkDashboard } from "@/shared/api/benchmarks";
export type BenchmarkConfig = { project: string; dataset: string; location: string; bucket: string };
function safe(n: number): void {
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) throw new Error("Unsafe numeric value");
}
export function rate(numerator: number | null, denominator: number | null): number | null {
  if (denominator !== null && (!Number.isSafeInteger(denominator) || denominator < 0))
    throw new Error("Invalid denominator");
  if (numerator !== null) {
    safe(numerator);
    if (numerator < 0) throw new Error("Invalid numerator");
  }
  return numerator === null || denominator === null || denominator === 0 ? null : numerator / denominator;
}
export function combine(rows: { numerator: number; denominator: number }[]): number | null {
  let numerator = 0,
    denominator = 0;
  for (const r of rows) {
    rate(r.numerator, r.denominator);
    numerator += r.numerator;
    denominator += r.denominator;
    safe(numerator);
    safe(denominator);
  }
  return rate(numerator, denominator);
}
const numeric =
  /^(n|errors|total|count|failures|page|revision|repeat_index|gold_revision|repeats|passing_repeats|gold_rank|keyword_rank|vector_rank|k|numerator|denominator|median_days|actual_value|target_value|checked_numbers|wrong_numbers_shown|number_audit_n|proposed_n|proposed_errors|proposed_total|run_count)$|(_numerator|_denominator|_n|_value)$/;
export function normalize(row: Record<string, unknown>): BenchmarkRow {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(row)) {
    let value =
      raw instanceof Date
        ? raw.toISOString()
        : raw && typeof raw === "object" && "value" in raw
          ? (raw as { value: unknown }).value
          : raw;
    if (value !== null && numeric.test(key) && typeof value === "string") value = Number(value);
    if (typeof value === "number") {
      safe(value);
      if (
        /(_denominator|_n)$|^(n|denominator|errors|total|count|failures|checked_numbers|wrong_numbers_shown|number_audit_n)$/.test(
          key,
        ) &&
        (!Number.isSafeInteger(value) || value < 0)
      )
        throw new Error("Invalid count");
    }
    out[key] = value;
  }
  return BenchmarkRow.parse(out);
}
export function empty(configured: boolean, reason?: "not_configured" | "unavailable"): BenchmarkDashboard {
  return {
    configured,
    available: configured && !reason,
    ...(reason ? { reason } : {}),
    runs: [],
    scores: [],
    failures: [],
    questions: [],
    gold: [],
    targets: [],
    retrieval: [],
    goldDetail: [],
    regressions: [],
    scoped: [],
    inventoryCounts: [],
    nextCursor: null,
    selectedRunId: null,
  };
}
