// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { SourcesView } from "@/components/knowledge/sources/SourcesView";
import { renderRoute } from "./render";
const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/knowledge/client", async (original) => ({ ...(await original<object>()), knowledgeClient: { call } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { email: "reader@example.invalid" } }) }));
const catalog = () => [
  synthetic.documentsReply().documents[0],
  {
    ...synthetic.documentsReply().documents[0],
    doc_id: "synthetic-b",
    title: "Second source",
    collection: "OTHER",
    document_type: "memo",
    tables_flagged: 1,
  },
];
beforeEach(() =>
  call
    .mockReset()
    .mockImplementation(async (tool: string) =>
      tool === "documents"
        ? { documents: catalog() }
        : tool === "version"
          ? synthetic.versionReply()
          : synthetic.reviewsReply(),
    ),
);
afterEach(cleanup);
const mount = (url = "/knowledge/sources?dock=open&q=measure") =>
  renderRoute(
    <KnowledgeProvider>
      <SourcesView />
    </KnowledgeProvider>,
    url,
  );
import { expect, it } from "vitest";
import { clearSourceFilters, resolveSourceScope } from "@/lib/knowledge/filters";
import { synthetic } from "./synthetic";
it("combines facets and preserves unrelated URL values on clear", () =>
  expect(clearSourceFilters(new URLSearchParams("collection=C&type=report&dock=open&q=measure")).toString()).toBe(
    "dock=open&q=measure",
  ));
it("does not widen a parked-only or empty chosen scope", () => {
  expect(
    resolveSourceScope([{ ...synthetic.documentsReply().documents[0], status: "parked", intake: "scanned" }], {
      intake: "scanned",
    }),
  ).toEqual({ docIds: [], empty: true });
  expect(resolveSourceScope(synthetic.documentsReply().documents, { docs: "" })).toEqual({ docIds: [], empty: true });
});

it("mounts facet counts and retains disabled zero-count options", async () => {
  mount("/knowledge/sources?collection=DEMO");
  await screen.findByRole("link", { name: "Synthetic source" });
  const type = screen.getByRole("combobox", { name: "Document type" });
  expect((within(type).getByRole("option", { name: "memo (0)" }) as HTMLOptionElement).disabled).toBe(true);
  expect((within(type).getByRole("option", { name: "report (1)" }) as HTMLOptionElement).disabled).toBe(false);
  const collection = screen.getByRole("combobox", { name: "Collection" });
  expect(within(collection).getByRole("option", { name: "OTHER (1)" })).toBeTruthy();
  expect(screen.getByText("1 of 2 sources")).toBeTruthy();
});
it("restores facet selections and catalog rows on back and forward navigation", async () => {
  const route = mount();
  await screen.findByRole("link", { name: "Second source" });
  fireEvent.change(screen.getByRole("combobox", { name: "Collection" }), { target: { value: "DEMO" } });
  expect(screen.queryByRole("link", { name: "Second source" })).toBeNull();
  expect(route.location()).toContain("dock=open&q=measure&collection=DEMO");
  act(() => route.router.back());
  expect(screen.getByRole("link", { name: "Second source" })).toBeTruthy();
  expect((screen.getByRole("combobox", { name: "Collection" }) as HTMLSelectElement).value).toBe("");
  act(() => route.router.forward());
  expect((screen.getByRole("combobox", { name: "Collection" }) as HTMLSelectElement).value).toBe("DEMO");
  fireEvent.click(screen.getByText("Clear filters"));
  expect(route.location()).toBe("/knowledge/sources?dock=open&q=measure");
});
it("keeps the catalog usable when feedback history fails and never widens down-vote scope", async () => {
  call.mockImplementation(async (tool: string) => {
    if (tool === "reviews") throw new Error("history offline");
    return tool === "version" ? synthetic.versionReply() : { documents: catalog() };
  });
  const route = mount();
  await waitFor(() => expect(screen.getByText(/Feedback history unavailable/)).toBeTruthy());
  expect((screen.getByRole("option", { name: "Has down votes" }) as HTMLOptionElement).disabled).toBe(true);
  expect(screen.getByRole("link", { name: "Second source" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Flagged tables for Second source/ }));
  expect(screen.getByText("Review history is unavailable.")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  route.navigate("/knowledge/sources?review=down");
  expect(screen.getByText("No sources match these filters.")).toBeTruthy();
});

it("describes unreadable pages in plain language", async () => {
  call.mockImplementation(async (tool: string) =>
    tool === "documents"
      ? { documents: [{ ...catalog()[0], tags: { unreadable_pages: 2 } }] }
      : tool === "version"
        ? synthetic.versionReply()
        : synthetic.reviewsReply(),
  );
  mount();
  expect(await screen.findByText("loaded · Some pages unreadable")).toBeTruthy();
});
