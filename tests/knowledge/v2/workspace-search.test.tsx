// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { WorkspaceSearch } from "@/components/WorkspaceSearch";
import { renderRoute } from "./render";
import { usePathname, useSearchParams } from "next/navigation";
import { synthetic } from "./synthetic";
vi.mock("@/components/knowledge/KnowledgeProvider", () => ({
  useKnowledge: () => ({ documents: synthetic.documentsReply().documents }),
}));
afterEach(cleanup);
it("preserves active source scope when a catalog suggestion is chosen", () => {
  function Location() {
    return (
      <output data-testid="location">
        {usePathname()}?{useSearchParams().toString()}
      </output>
    );
  }
  renderRoute(
    <>
      <WorkspaceSearch />
      <Location />
    </>,
    "/knowledge/sources?collection=C&type=report&dock=open",
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Search sources" }), { target: { value: "Synthetic" } });
  fireEvent.click(screen.getByRole("option", { name: /Synthetic source/ }));
  const target = new URL(screen.getByTestId("location").textContent!, "http://localhost");
  expect(target.pathname).toBe("/knowledge/sources/synthetic-a");
  expect(target.searchParams.get("collection")).toBe("C");
  expect(target.searchParams.get("type")).toBe("report");
  expect(target.searchParams.get("dock")).toBe("open");
  expect(target.searchParams.get("page")).toBe("1");
});
