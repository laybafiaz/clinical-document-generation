import type { BenchmarkDashboard } from "@/shared/api/benchmarks";
import { DataTable, SourceLinks } from "./common";
export function FailureTable({ data }: { data: BenchmarkDashboard }) {
  return (
    <section>
      <h2>Failures and regressions</h2>
      <DataTable
        caption="Failure categories · selected run"
        rows={data.failures}
        columns={[
          "arm",
          "category",
          "count",
          "failures",
          "share",
          "share_denominator",
          "headline_count",
          "headline_share",
          "headline_share_denominator",
          "error_count",
          "proposed_count",
        ]}
      />
      <DataTable
        caption="Question inspection · latest trigger or exact historical revisions"
        rows={data.questions}
        columns={[
          "question_id",
          "arm",
          "status",
          "gold_revision",
          "question",
          "gold_answer",
          "prediction",
          "category",
          "error",
          "repeat_index",
          "repeats",
          "passing_repeats",
        ]}
      />
      <SourceLinks rows={data.questions} />
      <DataTable
        caption="Scheduled regressions from matched previous run"
        rows={data.regressions}
        columns={["question_id", "arm", "previous_run_id", "previous_answer_pass", "answer_pass", "category"]}
      />
      <SourceLinks rows={data.regressions} />
    </section>
  );
}
