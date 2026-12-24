// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SearchResults, groupSourceHits } from "@/components/knowledge/sources/SearchResults";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { renderRoute } from "./render";
import { synthetic } from "./synthetic";
import type { Schema } from "@/shared/knowledge/v2/types";
const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/knowledge/client", async (original) => ({ ...(await original<object>()), knowledgeClient: { call } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { email: "reader@example.invalid" } }) }));
vi.mock("@/lib/knowledge/prefetch", () => ({
  primeSourcePage: () => {},
  cancelPrefetch: () => {},
  resetKnowledgeCaches: () => {},
}));
const catalog = () => [
  synthetic.documentsReply().documents[0],
  { ...synthetic.documentsReply().documents[0], doc_id: "synthetic-b", title: "Second source" },
  { ...synthetic.documentsReply().documents[0], doc_id: "synthetic-c", title: "Third source" },
  { ...synthetic.documentsReply().documents[0], doc_id: "parked", title: "Parked source", status: "parked" as const },
];
beforeEach(() => {
  call.mockReset().mockImplementation(async (tool: string) => {
    if (tool === "version") return synthetic.versionReply();
    if (tool === "documents") return { documents: catalog() };
    if (tool === "reviews") return synthetic.reviewsReply();
    return synthetic.searchReply();
  });
});
afterEach(cleanup);
const mount = (url = "/knowledge/sources/search?q=samples&dock=open&mode=keyword") =>
  renderRoute(
    <KnowledgeProvider>
      <SearchResults />
    </KnowledgeProvider>,
    url,
  );
const searches = () => call.mock.calls.filter(([tool]) => tool === "search");
it("groups multiple documents in first-hit order and keeps passage order", () => {
  const hit = synthetic.searchReply().hits[0];
  expect(
    groupSourceHits([{ ...hit, doc_id: "synthetic-b" }, hit, { ...hit, chunk_id: "second" }]).map((g) => [
      g.docId,
      g.hits.map((h) => h.chunk_id),
    ]),
  ).toEqual([
    ["synthetic-b", ["chunk-a"]],
    ["synthetic-a", ["chunk-a", "second"]],
  ]);
});
it("never issues a search for an explicitly empty scope", async () => {
  mount("/knowledge/sources/search?q=samples&docs=");
  await screen.findByText("No readable sources match this scope.");
  expect(searches()).toHaveLength(0);
});
it("selects two loaded documents, updates URL scope, and clears filters without losing the rest", async () => {
  const route = mount();
  await screen.findByRole("link", { name: "Open page" });
  expect(searches().at(-1)?.[1].doc_ids).toEqual(["synthetic-a", "synthetic-b", "synthetic-c"]);
  const initialSearchCount = searches().length;
  const select = screen.getByRole("listbox", { name: "Documents" }) as HTMLSelectElement;
  expect(within(select).queryByText("Parked source")).toBeNull();
  for (const option of select.options) option.selected = ["synthetic-a", "synthetic-b"].includes(option.value);
  fireEvent.change(select);
  await waitFor(() =>
    expect(new URL(route.location(), "http://local").searchParams.get("docs")).toBe("synthetic-a,synthetic-b"),
  );
  await waitFor(() => expect(searches()).toHaveLength(initialSearchCount + 1));
  expect(searches().at(-1)?.[1].doc_ids).toEqual(["synthetic-a", "synthetic-b"]);
  fireEvent.click(screen.getByText("Clear filters"));
  expect(route.location()).toBe("/knowledge/sources/search?q=samples&dock=open&mode=keyword");
  for (const option of select.options) option.selected = false;
  fireEvent.change(select);
  await screen.findByText("No readable sources match this scope.");
  expect(new URL(route.location(), "http://local").searchParams.get("docs")).toBe("");
  const before = searches().length;
  await act(async () => {});
  expect(searches()).toHaveLength(before);
});
it("filters a long document list by typing without losing chosen scope", async () => {
  const docs = Array.from({ length: 405 }, (_, i) => ({ ...catalog()[0], doc_id: `doc-${i}`, title: `Document ${i}` }));
  call.mockImplementation(async (tool: string) =>
    tool === "documents"
      ? { documents: docs }
      : tool === "version"
        ? synthetic.versionReply()
        : tool === "reviews"
          ? synthetic.reviewsReply()
          : synthetic.searchReply(),
  );
  mount("/knowledge/sources/search?q=samples&docs=doc-1,doc-400");
  const input = await screen.findByRole("searchbox", { name: "Filter documents" });
  fireEvent.change(input, { target: { value: "Document 400" } });
  const select = screen.getByRole("listbox", { name: "Documents" }) as HTMLSelectElement;
  expect(
    Array.from(select.options)
      .filter((o) => !o.hidden)
      .map((o) => o.value),
  ).toEqual(["doc-400"]);
  expect(Array.from(select.selectedOptions).map((o) => o.value)).toEqual(["doc-1", "doc-400"]);
});
it("mounts ordered groups, disclosures, and changes search facets", async () => {
  const hit = synthetic.searchReply().hits[0];
  call.mockImplementation(async (tool: string) =>
    tool === "search"
      ? { hits: [{ ...hit, doc_id: "synthetic-b", chunk_id: "b" }, hit, { ...hit, chunk_id: "a2" }], latency_ms: 1 }
      : tool === "documents"
        ? { documents: catalog() }
        : tool === "version"
          ? synthetic.versionReply()
          : synthetic.reviewsReply(),
  );
  mount();
  await screen.findByText("1 more passage");
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
    "Second source",
    "Synthetic source",
  ]);
  const summary = screen.getByText("1 more passage");
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "table" } });
  await waitFor(() => expect(searches().at(-1)?.[1].kinds).toEqual(["table"]));
  fireEvent.change(screen.getByRole("combobox", { name: "Mode" }), { target: { value: "vector" } });
  await waitFor(() => expect(searches().at(-1)?.[1].mode).toBe("vector"));
});
it("retries a failed query", async () => {
  let attempts = 0;
  call.mockImplementation(async (tool: string) => {
    if (tool === "search") {
      if (++attempts === 1) throw new Error("offline");
      return synthetic.searchReply();
    }
    return tool === "documents"
      ? { documents: catalog() }
      : tool === "version"
        ? synthetic.versionReply()
        : synthetic.reviewsReply();
  });
  mount();
  fireEvent.click(await screen.findByText("Try again"));
  await screen.findByRole("link", { name: "Open page" });
  expect(attempts).toBe(2);
});
it("cancels an overlapping query and ignores its late reply", async () => {
  const pending: { resolve: (reply: { hits: Schema<"Hit">[]; latency_ms: number }) => void; signal: AbortSignal }[] =
    [];
  call.mockImplementation((tool: string, _input: unknown, options: { signal: AbortSignal }) =>
    tool === "search"
      ? new Promise((resolve) => pending.push({ resolve, signal: options.signal }))
      : Promise.resolve(
          tool === "documents"
            ? { documents: catalog() }
            : tool === "version"
              ? synthetic.versionReply()
              : synthetic.reviewsReply(),
        ),
  );
  const route = mount();
  await waitFor(() => expect(pending).toHaveLength(1));
  route.navigate("/knowledge/sources/search?q=newer");
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal.aborted).toBe(true);
  await act(async () =>
    pending[1].resolve({ hits: [{ ...synthetic.searchReply().hits[0], text: "Newer passage" }], latency_ms: 1 }),
  );
  await waitFor(() => expect(screen.getByRole("article").textContent).toContain("Newer passage"));
  await act(async () => pending[0].resolve(synthetic.searchReply()));
  expect(screen.queryByText("Samples were measured.")).toBeNull();
});

it("filters the default all-document selection in a long catalog", async () => {
  const docs = Array.from({ length: 405 }, (_, i) => ({ ...catalog()[0], doc_id: `doc-${i}`, title: `Document ${i}` }));
  call.mockImplementation(async (tool: string) =>
    tool === "documents"
      ? { documents: docs }
      : tool === "version"
        ? synthetic.versionReply()
        : tool === "reviews"
          ? synthetic.reviewsReply()
          : synthetic.searchReply(),
  );
  mount();
  await screen.findByRole("link", { name: "Open page" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter documents" }), { target: { value: "Document 400" } });
  const select = screen.getByRole("listbox", { name: "Documents" }) as HTMLSelectElement;
  expect(
    Array.from(select.options)
      .filter((o) => !o.hidden)
      .map((o) => o.value),
  ).toEqual(["doc-400"]);
  expect(select.selectedOptions.length).toBe(405);
});

it("uses singular wording for one additional passage", async () => {
  const hit = synthetic.searchReply().hits[0];
  call.mockImplementation(async (tool: string) =>
    tool === "version"
      ? synthetic.versionReply()
      : tool === "documents"
        ? { documents: catalog() }
        : tool === "reviews"
          ? synthetic.reviewsReply()
          : { ...synthetic.searchReply(), hits: [hit, { ...hit, chunk_id: "second" }] },
  );
  mount();
  expect(await screen.findByText("1 more passage")).toBeTruthy();
});
