// @vitest-environment jsdom
import { expect, it } from "vitest";
import { sanitizeSourceHtml } from "@/lib/knowledge/sections";
import { tableRowPassage } from "@/lib/knowledge/table-row";
it("preserves printed merged cells and strips executable destinations", () => {
  const html = sanitizeSourceHtml(
    '<table><tr><td rowspan="2">A</td><td><sup>2</sup></td></tr></table><script>alert(1)</script><img src="https://foreign.invalid/a"><a href="javascript:alert(1)" onclick="bad()">Read</a>',
  );
  expect(html).toContain('rowspan="2"');
  expect(html).toContain("<sup>2</sup>");
  expect(html).not.toMatch(/script|onclick|src=|href=/);
  expect(html).not.toContain("alert");
});
it("finds logical row values carried by rowspans", () => {
  const doc = new DOMParser().parseFromString(
    '<table><tr><td rowspan="2">A</td><td>10</td></tr><tr><td>20</td></tr></table>',
    "text/html",
  );
  expect(tableRowPassage(doc.querySelectorAll("tr")[1])).toBe("A | 20");
});

import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { SectionTree } from "@/components/knowledge/sources/SectionTree";
import { TablesList } from "@/components/knowledge/sources/TablesList";
import { ChunkList } from "@/components/knowledge/sources/ChunkList";
import { synthetic } from "./synthetic";
afterEach(cleanup);
it("mounts the printed section hierarchy and preserves proof URL context", () => {
  const parent = synthetic.readReply().section;
  const child = {
    ...parent,
    section_id: "child",
    parent_id: parent.section_id,
    path: ["1", "1.2"],
    title: "Child heading",
    page_start: 2,
  };
  render(
    <SectionTree sections={[parent, child]} selected="child" query={new URLSearchParams("dock=open&q=measure")} />,
  );
  const links = within(screen.getByRole("navigation", { name: "Source sections" })).getAllByRole("link");
  expect(links[0].textContent).toContain("Summary");
  expect(links[1].textContent).toContain("1.2Child heading");
  expect(links[1].style.paddingLeft).toBe("20px");
  expect(links[1].getAttribute("aria-current")).toBe("page");
  expect(links[1].getAttribute("href")).toBe("/knowledge/sources/synthetic-a?dock=open&q=measure&page=2&section=child");
});
it("mounts continued tables with links to the preceding printed page", () => {
  const chunk = synthetic.readReply().chunks[0];
  const tables = [
    {
      ...chunk,
      kind: "table" as const,
      table_id: "previous",
      html: "<table><tr><td>10</td></tr></table>",
      page_start: 1,
    },
    {
      ...chunk,
      chunk_id: "continued",
      kind: "table" as const,
      table_id: "next",
      page_start: 2,
      html: "<table><tr><td>20</td></tr></table>",
      notes: { continued_from: "previous" },
    },
  ];
  render(<TablesList chunks={tables} onSelect={() => {}} query={new URLSearchParams("dock=open")} />);
  const link = screen.getByText("Continued from previous table");
  fireEvent.click(link.closest("details")!.querySelector("summary")!);
  expect(link.getAttribute("href")).toBe("/knowledge/sources/synthetic-a?dock=open&page=1&table=previous");
  expect(screen.getByText("20")).toBeTruthy();
});
it("pages tables in groups of 50 without losing the final item", () => {
  const chunks = Array.from({ length: 101 }, (_, i) => ({
    ...synthetic.readReply().chunks[0],
    kind: "table" as const,
    chunk_id: `table-chunk-${i}`,
    table_id: null,
    title: `Printed table ${i}`,
  }));
  const { container } = render(<TablesList chunks={chunks} onSelect={() => {}} query={new URLSearchParams()} />);
  expect(container.querySelectorAll(".knowledge-table")).toHaveLength(50);
  fireEvent.click(screen.getByText("Next tables"));
  expect(screen.getByText("101 tables · page 2 of 3")).toBeTruthy();
  expect(container.querySelectorAll(".knowledge-table")).toHaveLength(50);
  fireEvent.click(screen.getByText("Next tables"));
  expect(container.querySelectorAll(".knowledge-table")).toHaveLength(1);
  expect(container.querySelector(".knowledge-table summary")?.textContent).toContain("Printed table 100");
  fireEvent.click(screen.getByText("Previous tables"));
  expect(container.querySelectorAll(".knowledge-table")).toHaveLength(50);
});
it("pages chunks and exposes raw HTML and stored embedding input as text", () => {
  const chunks = Array.from({ length: 51 }, (_, i) => ({
    ...synthetic.readReply().chunks[0],
    chunk_id: `raw-${i}`,
    text: `Printed chunk ${i}`,
    html: `<p>Raw ${i}</p>`,
    notes: { embedding_input: `Stored input ${i}` },
  }));
  const { container } = render(<ChunkList chunks={chunks} />);
  expect(container.querySelectorAll(".knowledge-chunk")).toHaveLength(50);
  fireEvent.click(screen.getByText("Next chunks"));
  expect(container.querySelectorAll(".knowledge-chunk")).toHaveLength(1);
  fireEvent.click(container.querySelector(".knowledge-chunk > summary")!);
  fireEvent.click(screen.getByText("Stored embedding input"));
  expect(screen.getByText("Stored input 50").tagName).toBe("PRE");
  fireEvent.click(screen.getByText("HTML source"));
  expect(screen.getByText("<p>Raw 50</p>").tagName).toBe("PRE");
  expect(screen.getByText("Printed chunk 50").tagName).toBe("PRE");
  fireEvent.click(screen.getByText("Previous chunks"));
  fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "figure" } });
  expect(screen.getByText("0 chunks · page 1 of 1")).toBeTruthy();
});

vi.mock("@/components/knowledge/KnowledgeProvider", () => ({
  useKnowledge: () => ({ refreshReviews: async () => {}, reviews: null, historyError: false }),
}));

it("shows an unnumbered heading once", () => {
  const section = synthetic.readReply().section;
  render(
    <SectionTree
      sections={[
        { ...section, section_id: "intro", path: ["Introduction"], title: "Introduction" },
        { ...section, section_id: "weight", path: ["4", "4.2"], title: "Body weight" },
      ]}
      selected={undefined}
      query={new URLSearchParams()}
    />,
  );
  const links = screen.getAllByRole("link");
  expect(links[0].textContent).toBe("Introduction");
});
it("keeps distinct repeated cells and includes a spanning cell only once", () => {
  const doc = new DOMParser().parseFromString(
    '<table><tr><td colspan="2">Group</td><td>10</td><td>10</td></tr></table>',
    "text/html",
  );
  expect(tableRowPassage(doc.querySelector("tr")!)).toBe("Group | 10 | 10");
});
it("formats identical repeated row citations with the same cell separators", async () => {
  const { citationRowPassage } = await import("@/lib/knowledge/table-row");
  expect(
    citationRowPassage("<table><tr><td>A</td><td>10</td></tr><tr><td>A</td><td>10</td></tr></table>", "A 10"),
  ).toBe("A | 10");
});

it("shows 4.2 from the last path element without prefixing its parent number", () => {
  render(
    <SectionTree
      sections={[{ ...synthetic.readReply().section, path: ["4", "4.2"], title: "Body weight" }]}
      selected={undefined}
      query={new URLSearchParams()}
    />,
  );
  expect(screen.getByRole("link").textContent).toBe("4.2Body weight");
});

import { SourceDocumentWorkspace } from "@/components/knowledge/sources/SourceDocumentWorkspace";
import { renderRoute } from "./render";
import { RenderedSection } from "@/components/knowledge/sources/RenderedSection";
import { knowledgeClient } from "@/lib/knowledge/client";
import { waitFor } from "@testing-library/react";
it("renders loaded section chunks as printed HTML without another read", () => {
  const call = vi.spyOn(knowledgeClient, "call");
  const section = { ...synthetic.readReply().section, html: "", text: "Printed heading\nPrinted paragraph" };
  const chunks = [
    { ...synthetic.readReply().chunks[0], html: "<h3>Printed heading</h3>" },
    { ...synthetic.readReply().chunks[0], chunk_id: "second", html: "<p>Printed paragraph</p>" },
    { ...synthetic.readReply().chunks[0], section_id: "other", html: "<p>Other section</p>" },
  ];
  const { container } = renderRoute(
    <SourceDocumentWorkspace
      detail={{ document: synthetic.documentsReply().documents[0], sections: [section], chunks }}
      loadingDetails={false}
      pageOutlet={<p>Printed page</p>}
    />,
    "/knowledge/sources/synthetic-a?section=section-a",
  );
  expect(screen.getByRole("heading", { name: "Printed heading", level: 3 })).toBeTruthy();
  expect(container.querySelector(".knowledge-printed p")?.textContent).toBe("Printed paragraph");
  expect(screen.queryByText("Other section")).toBeNull();
  expect(call).not.toHaveBeenCalled();
  call.mockRestore();
});
it("reads a section by path only when its chunks are not loaded", async () => {
  const reply = synthetic.readReply();
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue(reply);
  render(<RenderedSection section={{ ...reply.section, html: "", text: "" }} chunks={[]} onSelect={() => {}} />);
  await waitFor(() => expect(screen.getByText("Samples were measured.").tagName).toBe("P"));
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]).toEqual({ doc_id: "synthetic-a", section_path: ["1"] });
  call.mockRestore();
});
it("reads the section when its text chunks carry no printed HTML", async () => {
  // The service sends HTML for table chunks only; section text comes from the section read.
  const reply = synthetic.readReply();
  const section = { ...reply.section, html: "", text: "" };
  const chunks = [
    { ...reply.chunks[0], kind: "section" as const, html: "", text: "Samples were measured." },
    { ...reply.chunks[0], chunk_id: "table-chunk", kind: "table" as const, html: "<table><tr><td>1</td></tr></table>" },
  ];
  const sectionReply = {
    ...reply,
    section: { ...reply.section, html: "<h2>1. Methods</h2><p>Samples were measured.</p>" },
  };
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue(sectionReply);
  render(<RenderedSection section={section} chunks={chunks} onSelect={() => {}} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "1. Methods", level: 2 })).toBeTruthy());
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]).toEqual({ doc_id: section.doc_id, section_path: section.path });
  call.mockRestore();
});
