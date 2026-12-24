import { sourceSchemas } from "./schemas";
import { BigQuery } from "@google-cloud/bigquery";
import { createHash } from "node:crypto";
import { BenchmarkFilters, RunId, type BenchmarkDashboard, type BenchmarkRow } from "@/shared/api/benchmarks";
import { bigQueryQuery, type Query } from "../data/query";
import { identifier, where, type VIEWS } from "./queries";
import { HttpError } from "../errors";
import { empty, normalize, type BenchmarkConfig } from "./types";
const globalFields = ["trigger", "arm", "from", "to"];
const slices = ["source", "kind", "status", "author"];
export class BenchmarkStore {
  private query?: Query;
  constructor(
    private config: BenchmarkConfig,
    query?: Query,
  ) {
    if (config.project && config.dataset) {
      identifier(config, "v_dash_rows");
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(config.location)) throw new Error("Invalid benchmark location");
    }
    this.query = query;
  }
  async outputsUri(runId: string): Promise<string | null> {
    RunId.parse(runId);
    if (!this.config.project || !this.config.dataset) return null;
    const rows = await this.run(
      "SELECT DISTINCT outputs_uri FROM " + identifier(this.config, "v_dash_rows") + " WHERE run_id=@runId LIMIT 2",
      { runId },
    );
    return rows.length === 1 && typeof rows[0].outputs_uri === "string" ? rows[0].outputs_uri : null;
  }
  private async run(sql: string, params: Parameters<Query>[1]): Promise<BenchmarkRow[]> {
    this.query ??= bigQueryQuery(new BigQuery({ projectId: this.config.project }), this.config.location, true);
    return (await this.query(sql, params)).map(normalize);
  }
  async read(input: BenchmarkFilters): Promise<BenchmarkDashboard> {
    const filters = BenchmarkFilters.parse(input);
    if (!this.config.project || !this.config.dataset) return empty(false, "not_configured");
    const signature = createHash("sha256")
      .update(JSON.stringify({ ...filters, cursor: undefined }))
      .digest("hex");
    let after: { started: string; id: string } | null = null;
    if (filters.cursor) {
      try {
        const c = JSON.parse(Buffer.from(filters.cursor, "base64url").toString());
        if (
          c.signature !== signature ||
          !/^\d{4}-\d{2}-\d{2}T/.test(c.started) ||
          !Number.isFinite(Date.parse(c.started))
        )
          throw new Error();
        RunId.parse(c.id);
        after = c;
      } catch {
        throw new HttpError(400, "invalid_cursor", "Invalid benchmark cursor.");
      }
    }
    try {
      const base = where(filters, [...globalFields, "runId"], { limit: filters.limit + 1 });
      if (after) {
        base.sql += " AND (started_at < TIMESTAMP(@started) OR (started_at=TIMESTAMP(@started) AND run_id < @id))";
        base.params.started = after.started;
        base.params.id = after.id;
      }
      const runs = await this.run(
        `WITH all_arms AS (SELECT run_id, started_at, label, trigger, SUM(n) n, SUM(errors) errors, SUM(total) total, COUNT(DISTINCT run_id) run_count FROM ${identifier(this.config, "v_dash_scores")} WHERE ${base.sql} GROUP BY run_id,started_at,label,trigger), outputs AS (SELECT run_id, MAX(outputs_uri) outputs_uri FROM ${identifier(this.config, "v_dash_rows")} GROUP BY run_id) SELECT * FROM all_arms LEFT JOIN outputs USING(run_id) ORDER BY started_at DESC,run_id DESC LIMIT @limit`,
        base.params,
      );
      const hasMore = runs.length > filters.limit;
      runs.splice(filters.limit);
      const selected = filters.runId ?? (typeof runs[0]?.run_id === "string" ? runs[0].run_id : null);
      const select = async (view: (typeof VIEWS)[number], fields: string[], extra = "", selectedOnly = false) => {
        const f = selectedOnly && selected ? { ...filters, runId: selected } : filters;
        const w = where(f, fields, { rowLimit: 500 });
        const rows = await this.run(
          `SELECT * FROM ${identifier(this.config, view)} WHERE ${w.sql}${extra ? " AND " + extra : ""} ORDER BY ${view === "v_dash_gold_detail" ? "question_id" : view === "v_dash_targets" ? "arm,metric" : "started_at DESC,run_id DESC"} LIMIT @rowLimit`,
          w.params,
        );
        for (const row of rows) sourceSchemas[view].parse(row);
        return rows;
      };
      const slice = where(filters, [...globalFields, ...slices, "runId"], { rowLimit: 500 });
      const scopedRead = this.run(
        `SELECT run_id, started_at, arm, SUM(scored_n) n, SUM(error_n) errors, COUNT(*) total, SUM(correct_n) correct_numerator, SUM(scored_n) correct_denominator, SUM(answer_pass_n) answer_pass_numerator, SUM(scored_n) answer_pass_denominator, IF(arm='production',NULL,SUM(anls_value)) mean_anls_numerator, IF(arm='production',NULL,COUNTIF(anls_value IS NOT NULL)) mean_anls_denominator, SUM(recall_5_n) recall_at_5_numerator, SUM(retrieval_n) recall_at_5_denominator FROM ${identifier(this.config, "v_dash_rows")} WHERE ${slice.sql} AND headline = TRUE GROUP BY run_id,started_at,arm ORDER BY started_at DESC,run_id DESC LIMIT @rowLimit`,
        slice.params,
      );
      const recall = where(filters, [...globalFields, ...slices, "runId"], { rowLimit: 500 });
      const retrievalRead = this.run(
        `SELECT run_id, MAX(started_at) started_at, arm, k, headline, SUM(recall_numerator) recall_numerator, SUM(recall_denominator) recall_denominator FROM ${identifier(this.config, "v_dash_retrieval")} WHERE ${recall.sql} ${filters.runId ? "" : "AND latest_trigger_run = TRUE"} GROUP BY run_id,arm,k,headline ORDER BY started_at DESC,run_id DESC,k LIMIT @rowLimit`,
        recall.params,
      );
      const inventory = where(filters, slices, { rowLimit: 500 });
      const inventoryRead = this.run(
        `SELECT dimension, value, COUNT(DISTINCT question_id) n FROM ${identifier(this.config, "v_dash_gold_detail")} CROSS JOIN UNNEST([STRUCT('status' AS dimension,status AS value),STRUCT('author',author),STRUCT('source',source),STRUCT('kind',kind)]) WHERE ${inventory.sql} GROUP BY dimension,value ORDER BY dimension,n DESC,value LIMIT @rowLimit`,
        inventory.params,
      );
      const [scores, failures, questions, gold, targets, retrieval, goldDetail, regressions, scoped, inventoryCounts] =
        await Promise.all([
          select("v_dash_scores", [...globalFields, "runId"]),
          select("v_dash_failures", ["trigger", "arm", "runId"], selected ? "" : "FALSE", true),
          select(filters.runId ? "v_dash_rows" : "v_dash_questions", [...globalFields, ...slices, "runId"]),
          select("v_dash_gold", ["trigger", "from", "to", "runId"]),
          select("v_dash_targets", []),
          retrievalRead,
          select("v_dash_gold_detail", slices),
          select("v_dash_rows", ["trigger", "arm", "runId", ...slices], "regression = TRUE", true),
          scopedRead,
          inventoryRead,
        ]);
      const last = runs.at(-1);
      return {
        ...empty(true),
        runs,
        scores,
        failures,
        questions,
        gold,
        targets,
        retrieval,
        goldDetail,
        regressions,
        scoped,
        inventoryCounts,
        selectedRunId: selected,
        nextCursor:
          hasMore && last
            ? Buffer.from(JSON.stringify({ signature, started: last.started_at, id: last.run_id })).toString(
                "base64url",
              )
            : null,
      };
    } catch {
      console.warn("benchmark_read_unavailable");
      return empty(true, "unavailable");
    }
  }
}
