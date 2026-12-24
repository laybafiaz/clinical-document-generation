// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BenchmarksView } from "@/components/benchmarks/BenchmarksView";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/client/benchmarks", () => ({ readBenchmarks: () => new Promise(() => {}) }));
afterEach(cleanup);

it("leaves empty filters out of the query whichever way the form is submitted", () => {
  render(<BenchmarksView />);
  const form = screen.getByRole("button", { name: "Apply filters" }).closest("form")!;
  (form.elements.namedItem("source") as HTMLInputElement).value = "synthetic-source";
  fireEvent.submit(form);
  const query = new FormData(form);
  expect(query.get("source")).toBe("synthetic-source");
  expect(query.get("trigger")).toBe("schedule");
  expect([...query.keys()].sort()).toEqual(["source", "trigger"]);
});
