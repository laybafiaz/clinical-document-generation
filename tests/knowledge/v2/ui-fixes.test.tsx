// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { AppTopbar } from "@/components/AppTopbar";
import { SourceDocumentWorkspace } from "@/components/knowledge/sources/SourceDocumentWorkspace";
import { SourcesView } from "@/components/knowledge/sources/SourcesView";
import { ReviewView } from "@/components/knowledge/ReviewView";
import { AnswerText } from "@/components/knowledge/AnswerText";
import { PageCanvas } from "@/components/knowledge/sources/PageCanvas";
import { assertPrintedCitations } from "@/lib/knowledge/citations";
import { knowledgeClient } from "@/lib/knowledge/client";
import { synthetic, browserTable } from "./synthetic";
import { renderRoute } from "./render";
const longTitle = "T".repeat(150);
vi.mock("@/lib/pageName", () => ({ namePage: () => {}, usePageName: () => longTitle }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { name: "Synthetic Reader", initials: "SR", persona: "skills-creator" },
    canAccess: () => true,
  }),
}));
vi.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/WorkspaceSearch", () => ({
  WorkspaceSearch: () => <form role="search" className="search-box" />,
}));
vi.mock("@/components/knowledge/KnowledgeProvider", () => ({
  useKnowledge: () => ({
    status: "ready",
    documents: synthetic.documentsReply().documents,
    filters: {},
    reviews: {
      feedback: [],
      flagged: [
        {
          ...browserTable(),
          source_id: "TEST-001",
          reason_code: "text_layer_unreadable",
          reason: "The text layer could not be read.",
          review: { state: "not_reviewed", user: null, at: null },
        },
      ],
    },
  }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("truncates a long final breadcrumb and reserves the desktop search width", () => {
  renderRoute(<AppTopbar />, "/knowledge/sources/synthetic-a");
  expect(screen.getByText(longTitle).getAttribute("title")).toBe(longTitle);
  expect(screen.getByText(longTitle).className).toContain("truncate");
  expect(screen.getByRole("search").parentElement!.className).toContain("lg:min-w-[240px]");
  expect(screen.getByText("Synthetic Reader").closest("button")!.parentElement!.parentElement!.className).toContain(
    "shrink-0",
  );
});
it("shows section loading instead of an empty index and leaves the printed page usable", () => {
  renderRoute(
    <SourceDocumentWorkspace
      detail={{ document: synthetic.documentsReply().documents[0], sections: [], chunks: [] }}
      loadingDetails
      pageOutlet={<p aria-label="Synthetic printed page">Printed page</p>}
    />,
    "/knowledge/sources/synthetic-a",
  );
  expect(screen.queryByText("No sections are available.")).toBeNull();
  expect(screen.getAllByText("Loading sections…").length).toBeGreaterThan(0);
  expect(screen.getByLabelText("Synthetic printed page")).toBeTruthy();
});
it("keeps intake badges on one line", () => {
  renderRoute(<SourcesView />, "/knowledge/sources");
  expect(screen.getByText("native").className).toContain("whitespace-nowrap");
});
it("prevents catalog headers from breaking inside words", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  expect(css.match(/\.knowledge-catalog th \{([^}]+)\}/)?.[1]).toMatch(/overflow-wrap:\s*normal/);
});
it("omits unreported embedding coverage and uses singular catalog counts", () => {
  renderRoute(<SourcesView />, "/knowledge/sources");
  expect(screen.queryByText(/Embedding coverage: Not reported/)).toBeNull();
  expect(screen.getByText("1 of 1 source")).toBeTruthy();
  expect(screen.getByText("0 figures · 0 down votes")).toBeTruthy();
});
it("uses the Sources field components and labels for Review filters", () => {
  renderRoute(<ReviewView />, "/knowledge/quality/review");
  for (const name of ["Collection", "Document type", "Intake"]) {
    const select = screen.getByRole("combobox", { name });
    expect(select.parentElement!.className).toContain("relative inline-flex");
    expect(select.closest("label")!.className).toContain("flex-col");
  }
  expect(screen.getByRole("searchbox", { name: "Find a source" })).toBeTruthy();
});
it("labels review reasons in plain language", () => {
  renderRoute(<ReviewView />, "/knowledge/quality/review");
  expect(screen.getByText("Unreadable text layer: The text layer could not be read.")).toBeTruthy();
  expect(screen.queryByText(/text_layer_unreadable/)).toBeNull();
});
it("tags review status and spaces its actions", () => {
  renderRoute(<ReviewView />, "/knowledge/quality/review");
  expect(screen.getByText("not reviewed").className).toContain("rounded-full");
  expect(screen.getByRole("link", { name: "Open source page" }).parentElement!.className).toContain("gap-3");
});
it("styles the not-reviewed checkbox with the shared field control", () => {
  renderRoute(<ReviewView />, "/knowledge/quality/review");
  expect(screen.getByRole("checkbox", { name: "Not reviewed only" }).className).toContain("accent-accent");
});
it("sends clicked table cells, superscripts and repeated values with pipe separators", async () => {
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue(synthetic.pageReply());
  const base = synthetic.readReply();
  const html = "<table><tr><td>Group<sup>c</sup></td><td>10</td><td>10</td><td>7.0<sup>b</sup></td></tr></table>";
  renderRoute(
    <SourceDocumentWorkspace
      detail={{
        document: synthetic.documentsReply().documents[0],
        sections: [{ ...base.section, page_end: 1, html }],
        chunks: [],
      }}
      loadingDetails={false}
      pageOutlet={<p>Printed page</p>}
    />,
    "/knowledge/sources/synthetic-a",
  );
  fireEvent.click(screen.getAllByText("10", { selector: "td" })[0]);
  await waitFor(() => expect(call).toHaveBeenCalled());
  expect(call.mock.calls[0].slice(0, 2)).toMatchObject([
    "page",
    { doc_id: "synthetic-a", page: 1, passage: "Groupc | 10 | 10 | 7.0b" },
  ]);
});
it("sends a row citation as the table cell text to the page tool", async () => {
  const base = synthetic.readReply();
  const citation = {
    n: 1,
    doc_id: "synthetic-a",
    chunk_id: "chunk-a",
    source_id: null,
    revision: null,
    section_id: null,
    table_id: "table-a",
    page: 1,
    passage: "Groupc 10 10 7.0b",
    checks: [],
    ok: true,
  };
  const answer = { ...synthetic.answerReply(), citations: [citation] };
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue({
    ...base,
    chunks: [
      {
        ...base.chunks[0],
        kind: "table",
        table_id: "table-a",
        html: "<table><tr><td>Group<sup>c</sup></td><td>10</td><td>10</td><td>7.0<sup>b</sup></td></tr></table>",
      },
    ],
  });
  await assertPrintedCitations(answer, ["synthetic-a"], knowledgeClient);
  renderRoute(<AnswerText answer={answer} />, "/knowledge/sources");
  const href = screen.getByRole("link").getAttribute("href")!;
  cleanup();
  call.mockResolvedValue(synthetic.pageReply());
  const url = new URL(href, "http://localhost");
  renderRoute(<PageCanvas docId="synthetic-a" page={1} passage={url.searchParams.get("passage") || undefined} />, href);
  await waitFor(() => expect(call.mock.calls.some(([tool]) => tool === "page")).toBe(true));
  expect(call.mock.calls.find(([tool]) => tool === "page")![1]).toEqual({
    doc_id: "synthetic-a",
    page: 1,
    passage: "Groupc | 10 | 10 | 7.0b",
  });
});
