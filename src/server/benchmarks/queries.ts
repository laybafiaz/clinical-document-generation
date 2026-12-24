import type { BenchmarkFilters } from "@/shared/api/benchmarks";
import type { QueryParams } from "../data/query";
import type { BenchmarkConfig } from "./types";
export const VIEWS = [
  "v_dash_scores",
  "v_dash_failures",
  "v_dash_questions",
  "v_dash_gold",
  "v_dash_targets",
  "v_dash_rows",
  "v_dash_retrieval",
  "v_dash_gold_detail",
] as const;
export function identifier(config: BenchmarkConfig, view: (typeof VIEWS)[number]): string {
  if (
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.project) ||
    !/^[A-Za-z0-9_]{1,1024}$/.test(config.dataset) ||
    !VIEWS.includes(view)
  )
    throw new Error("Invalid benchmark identifier");
  return `\`${config.project}.${config.dataset}.${view}\``;
}
export function where(
  filters: BenchmarkFilters,
  fields: readonly string[],
  extra: QueryParams = {},
): { sql: string; params: QueryParams } {
  const conditions: string[] = [];
  const params: QueryParams = { ...extra };
  for (const key of fields) {
    const value = filters[key as keyof BenchmarkFilters];
    if (value === undefined) continue;
    const column = key === "runId" ? "run_id" : key === "from" || key === "to" ? "run_date" : key;
    conditions.push(`${column} ${key === "from" ? ">=" : key === "to" ? "<=" : "="} @${key}`);
    params[key] = value;
  }
  return { sql: conditions.length ? conditions.join(" AND ") : "TRUE", params };
}
