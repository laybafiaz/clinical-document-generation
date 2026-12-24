// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DashboardPanels, GalleryFrame } from "@/components/benchmarks/BenchmarksView";
import { empty } from "@/server/benchmarks/types";
const runId = "20261008T010000-abcdef123456";
function data() {
  return {
    ...empty(true),
    selectedRunId: runId,
    runs: [{ run_id: runId, outputs_uri: `gs://synthetic-bucket/bench/${runId}/`, n: 2, errors: 1, total: 3 }],
    scores: [
      {
        run_id: runId,
        arm: "production",
        n: 2,
        errors: 1,
        total: 3,
        answer_pass_numerator: 1,
        answer_pass_denominator: 2,
        mean_anls_numerator: null,
        mean_anls_denominator: null,
        proposed_n: 1,
        proposed_errors: 0,
        proposed_total: 1,
        number_audit_n: 1,
        checked_numbers: 2,
        wrong_numbers_shown: 0,
      },
    ],
    targets: [
      {
        arm: "production",
        metric: "wrong_numbers_shown",
        actual_value: null,
        numerator: null,
        denominator: 2,
        outcome: "no data",
      },
    ],
    regressions: [
      {
        question_id: "synthetic",
        previous_run_id: "previous",
        previous_answer_pass: true,
        doc_id: "synthetic",
        page: 51,
      },
    ],
  };
}
afterEach(cleanup);
it("test_overview_scores_and_denominators", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getAllByText(/n=2/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/50.0%/).length).toBeGreaterThan(0);
});
it("test_proposed_separate", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getAllByText(/Proposed/).length).toBeGreaterThan(0);
});
it("test_null_production_anls", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getAllByText(/ANLS: no data/).length).toBeGreaterThan(0);
});
it("test_incomplete_number_audit_unknown", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getByText(/Wrong checked numbers: unknown/)).toBeTruthy();
  expect(screen.getByText(/audit 1\/2/)).toBeTruthy();
});
it("test_manual_does_not_move_targets", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getByText(/latest scheduled results/)).toBeTruthy();
  expect(screen.getAllByText("no data").length).toBeGreaterThan(0);
});
it("test_runs_and_regressions", () => {
  render(<DashboardPanels data={data()} />);
  expect(screen.getByText("previous")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Gallery" }).getAttribute("href")).toContain(runId);
});
it("test_zero_data_empty_state", () => {
  render(<DashboardPanels data={empty(false, "not_configured")} />);
  expect(screen.getByText("No benchmark results are available yet.")).toBeTruthy();
});
it("test_loading_and_permission_error", () => {
  render(<DashboardPanels data={null} error="Administrator access is required." />);
  expect(screen.getByRole("alert").textContent).toContain("Administrator");
  cleanup();
  render(<DashboardPanels data={null} />);
  expect(screen.getByRole("status").textContent).toContain("Loading");
});
it("gallery is isolated from the parent document", () => {
  render(<GalleryFrame runId={runId} />);
  expect(screen.getByTitle("Run evidence gallery").getAttribute("sandbox")).toBe("allow-scripts");
});
it("current inventory is distinct from historical health", () => {
  const dashboard = {
    ...empty(true),
    inventoryCounts: [{ dimension: "status", value: "reviewed", n: 4 }],
    gold: [{ run_id: runId, dimension: "status", value: "reviewed", numerator: 2, denominator: 3, rate: 2 / 3 }],
  };
  render(<DashboardPanels data={dashboard} />);
  expect(screen.getByText("reviewed · n=4")).toBeTruthy();
  expect(screen.getByText(/Historical health snapshots/)).toBeTruthy();
});
