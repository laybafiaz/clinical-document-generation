// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { TableReview } from "@/components/knowledge/TableReview";
import { knowledgeClient } from "@/lib/knowledge/client";
import { synthetic } from "./synthetic";
vi.mock("@/components/knowledge/KnowledgeProvider", () => ({
  useKnowledge: () => ({ refreshReviews: async () => {} }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("requires a problem description and retains automatic flagged status after confirmation", async () => {
  const table = { ...synthetic.tableReply(), check_status: "flagged" as const };
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue(synthetic.feedbackReply());
  render(<TableReview table={table} onOpenPage={() => {}} />);
  fireEvent.click(screen.getByText("Review table"));
  fireEvent.click(screen.getByText("Report a problem"));
  expect(screen.getByRole("alert").textContent).toContain("Describe the problem");
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Confirm values"));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][0]).toBe("feedback");
  expect(table.check_status).toBe("flagged");
});

it("suppresses duplicate submissions while feedback is pending", async () => {
  let resolve!: (value: ReturnType<typeof synthetic.feedbackReply>) => void;
  const call = vi.spyOn(knowledgeClient, "call").mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const table = { ...synthetic.tableReply(), check_status: "flagged" as const };
  render(<TableReview table={table} onOpenPage={() => {}} />);
  fireEvent.click(screen.getByText("Review table"));
  const confirm = screen.getByText("Confirm values");
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(call).toHaveBeenCalledTimes(1);
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  const { act } = await import("@testing-library/react");
  await act(async () => resolve(synthetic.feedbackReply()));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(table.check_status).toBe("flagged");
});
it("keeps ambiguous write errors and comments visible without automatically retrying", async () => {
  const call = vi.spyOn(knowledgeClient, "call").mockRejectedValue(new Error("reply lost after write"));
  render(<TableReview table={synthetic.tableReply()} onOpenPage={() => {}} />);
  fireEvent.click(screen.getByText("Review table"));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Check this printed value" } });
  fireEvent.click(screen.getByText("Report a problem"));
  fireEvent.click(screen.getByText("Send problem report"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Check history before sending again"));
  expect(call).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("dialog", { name: "Confirm problem report" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect((screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement).value).toBe(
    "Check this printed value",
  );
  expect(call).toHaveBeenCalledTimes(1);
});
