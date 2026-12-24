// @vitest-environment jsdom
import React from "react";
import { render, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StandardApproval } from "@/shared/knowledge/v2/standards";
import { StandardsAlpha } from "@/components/knowledge/StandardsAlpha";
afterEach(cleanup);
it("requires attribution for illustrative approved state", () => {
  expect(StandardApproval.safeParse({ state: "approved", version: "1" }).success).toBe(false);
  expect(
    StandardApproval.safeParse({ state: "approved", version: "1", approver: "Example reviewer", date: "2026-10-07" })
      .success,
  ).toBe(true);
});
it.each(["Style", "Compliance", "Legal"])("shows static alpha workflow for %s with no data calls", (area) => {
  const fetch = vi.spyOn(globalThis, "fetch");
  render(<StandardsAlpha area={area} />);
  expect(screen.getByText("ALPHA")).toBeTruthy();
  expect(screen.getByText(/Alpha: in testing/)).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockRestore();
});
it("includes the exact in-testing notice as contiguous readable text", () => {
  render(<StandardsAlpha />);
  expect(screen.getByText(/Alpha: in testing/).parentElement?.textContent).toBe(
    "Alpha: in testing. Standards move from Draft to In review. An Approved version records its approver, approval date and version. Retired versions remain in the history. Approval and version history are not available yet. No standards on this page are active or used by document generation.",
  );
});
