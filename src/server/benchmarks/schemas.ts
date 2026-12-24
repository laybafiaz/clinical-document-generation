import { z } from "zod";
import { Arm, RunId } from "@/shared/api/benchmarks";
const timestamp = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s)));
const count = z.number().int().nonnegative();
const nullableCount = count.nullable();
const metric = z.number().nonnegative().nullable();
const run = z.object({ run_id: RunId, started_at: timestamp }).passthrough();
const ratioFields: Record<string, z.ZodType> = {};
for (const prefix of ["", "proposed_"])
  for (const name of [
    "correct",
    "exact_match",
    "mean_anls",
    "answer_pass",
    "mrr",
    "unanswerable_pass",
    "parse_failure_share",
    "recall_at_1",
    "recall_at_3",
    "recall_at_5",
    "recall_at_10",
  ]) {
    ratioFields[prefix + name] = metric;
    ratioFields[prefix + name + "_numerator"] = metric;
    ratioFields[prefix + name + "_denominator"] = nullableCount;
  }
const prediction = run.extend({
  arm: Arm,
  question_id: z.string(),
  source: z.string(),
  doc_id: z.string(),
  page: count.positive(),
  status: z.enum(["reviewed", "example", "proposed", "disputed"]),
  gold_revision: nullableCount,
  gold_rank: nullableCount,
  keyword_rank: nullableCount,
  vector_rank: nullableCount,
  anls: metric,
  exact_match: z.boolean().nullable(),
  error: z.string().nullable(),
  previous_run_id: RunId.nullable(),
  regression: z.boolean(),
  previous_answer_pass: z.boolean().nullable(),
});
export const sourceSchemas = {
  v_dash_scores: run.extend({
    arm: Arm,
    n: count,
    errors: count,
    total: count,
    proposed_n: count,
    proposed_errors: count,
    proposed_total: count,
    checked_numbers: nullableCount,
    wrong_numbers_shown: nullableCount,
    number_audit_n: count,
    proposed_checked_numbers: nullableCount,
    proposed_wrong_numbers_shown: nullableCount,
    proposed_number_audit_n: count,
    ...ratioFields,
  }),
  v_dash_failures: run.extend({
    arm: Arm,
    category: z.string(),
    count,
    share: metric,
    share_numerator: count,
    share_denominator: count,
    headline_share: metric,
    headline_share_numerator: count,
    headline_share_denominator: count,
  }),
  v_dash_questions: prediction.extend({ repeats: count, passing_repeats: count }),
  v_dash_rows: prediction,
  v_dash_gold: run.extend({
    dimension: z.string(),
    value: z.string(),
    numerator: metric,
    denominator: nullableCount,
    rate: metric,
    median_days: metric,
  }),
  v_dash_targets: z
    .object({
      metric: z.string(),
      arm: Arm,
      actual_value: metric,
      numerator: metric,
      denominator: metric,
      outcome: z.enum(["met", "missed", "no data"]),
    })
    .passthrough(),
  v_dash_retrieval: run.extend({
    arm: Arm,
    source: z.string(),
    k: count,
    recall_numerator: count,
    recall_denominator: count,
  }),
  v_dash_gold_detail: z
    .object({
      question_id: z.string(),
      source: z.string(),
      doc_id: z.string(),
      page: count.positive(),
      status: z.enum(["reviewed", "example", "proposed", "disputed"]),
      revision: nullableCount,
    })
    .passthrough(),
};
