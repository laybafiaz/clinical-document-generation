// @vitest-environment jsdom
import React from "react";
import { useSearchParams } from "next/navigation";
import { afterEach, expect, it, vi } from "vitest";
import { screen, waitFor, cleanup, act } from "@testing-library/react";
import { PageCanvas } from "@/components/knowledge/sources/PageCanvas";
import { boxPercent, validGeometry } from "@/lib/knowledge/proof";
import { knowledgeClient } from "@/lib/knowledge/client";
import { renderRoute } from "./render";
import { synthetic } from "./synthetic";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("scales PDF-point boxes and refuses out-of-range geometry", () => {
  expect(boxPercent({ x0: 60, y0: 80, x1: 120, y1: 160 }, 600, 800)).toEqual({
    left: 10,
    top: 10,
    width: 10,
    height: 10,
  });
  expect(validGeometry({ ...synthetic.pageReply(), boxes: [[0, 0, 9999, 10]] })).toBe(false);
});
function Canvas() {
  const q = useSearchParams();
  return <PageCanvas docId="synthetic-a" page={Number(q.get("page"))} passage={q.get("passage") || ""} />;
}
it("ignores old proof replies after client navigation", async () => {
  let old: (value: ReturnType<typeof synthetic.pageReply>) => void = () => {};
  const call = vi.spyOn(knowledgeClient, "call");
  call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        old = resolve;
      }),
  );
  call.mockResolvedValue({ ...synthetic.pageReply(), page: 21, boxes: [[60, 80, 120, 160]] });
  const route = renderRoute(<Canvas />, "/knowledge/sources/synthetic-a?page=9&passage=Old");
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  route.navigate("/knowledge/sources/synthetic-a?page=21&passage=New");
  await waitFor(() => expect(screen.getByTestId("proof-box").getAttribute("data-page")).toBe("21"));
  await act(async () => old({ ...synthetic.pageReply(), page: 9, boxes: [[1, 1, 2, 2]] }));
  expect(screen.getByTestId("proof-box").getAttribute("data-page")).toBe("21");
});
