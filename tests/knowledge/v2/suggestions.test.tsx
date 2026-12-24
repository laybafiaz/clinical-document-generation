// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { QuestionsToTry } from "@/components/knowledge/QuestionsToTry";
import { SourceAskPanel } from "@/components/knowledge/SourceAskPanel";
import { AiDock, AiDockProvider } from "@/components/AiDock";
import { renderRoute } from "./render";
import { synthetic, source } from "./synthetic";
import type { Schema } from "@/shared/knowledge/v2/types";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/lib/knowledge/client", async (original) => ({
  ...(await original<object>()),
  knowledgeClient: { call: mocks.call },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { email: "reader@example.invalid", name: "Reader" }, canAccess: () => true }),
}));
const question = (id: string, group = "Overview", sourceIds = [source.source_id!]) => ({
  id,
  group,
  question: `Synthetic question ${id}?`,
  source_ids: sourceIds,
});
let questions = [question("one")];
let documents: Schema<"Document">[] = synthetic.documentsReply().documents;
beforeEach(() => {
  questions = [question("one")];
  documents = synthetic.documentsReply().documents;
  mocks.call.mockReset().mockImplementation(async (tool: string) => {
    if (tool === "version") return synthetic.versionReply();
    if (tool === "documents") return { documents };
    if (tool === "suggestions") return { questions };
    if (tool === "answer") return synthetic.answerReply();
    if (tool === "reviews") return synthetic.reviewsReply();
    return synthetic.readReply();
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
});
const mount = (dock = false, strict = false) =>
  renderRoute(
    <KnowledgeProvider>
      {dock ? (
        <AiDockProvider>
          <AiDock />
        </AiDockProvider>
      ) : (
        <SourceAskPanel />
      )}
    </KnowledgeProvider>,
    "/knowledge/sources?dock=open",
    strict,
  );
it.each([false, true])("shows samples in the empty conversation and asks in scope (dock=%s)", async (dock) => {
  mount(dock);
  await screen.findByRole("heading", { name: "Questions to try" });
  fireEvent.click(screen.getByRole("button", { name: questions[0].question }));
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith(
      "answer",
      {
        question: questions[0].question,
        doc_ids: [source.doc_id],
      },
      expect.any(Object),
    ),
  );
  expect(screen.queryByRole("heading", { name: "Questions to try" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  await screen.findByRole("heading", { name: "Questions to try" });
  expect(mocks.call.mock.calls.filter(([tool]) => tool === "suggestions")).toHaveLength(1);
});
it.each([
  [1, 9],
  [2, 4],
  [3, 3],
  [4, 3],
])("limits %s available groups to %s questions each with curated before outline", async (groups, limit) => {
  questions = Array.from({ length: groups * 12 }, (_, i) => ({
    ...question(`sample-${i}`, `Group ${Math.floor(i / 12)}`),
    origin: (i % 12 < 2 ? "curated" : "outline") as "curated" | "outline",
  }));
  mount();
  await screen.findByRole("heading", { name: "Questions to try" });
  for (let i = 0; i < groups; i++) {
    const section = screen.getByRole("region", { name: `Group ${i}` });
    expect(within(section).getAllByRole("button")).toHaveLength(limit);
    expect(within(section).getAllByRole("button")[0].textContent).toBe(`Synthetic question sample-${i * 12}?`);
  }
});
it("requires every source id in the loaded current scope and requests each scope", async () => {
  documents = [
    source,
    { ...source, doc_id: "synthetic-b", source_id: "TEST-002" },
    {
      ...source,
      doc_id: "synthetic-parked",
      source_id: "TEST-PARKED",
      status: "parked",
    },
  ];
  questions = [
    question("one"),
    question("both", "Overview", ["TEST-001", "TEST-002"]),
    question("parked", "Overview", ["TEST-PARKED"]),
    question("unknown", "Overview", ["TEST-UNKNOWN"]),
  ];
  const route = mount(false, true);
  await screen.findByRole("button", { name: questions[1].question });
  expect(screen.queryByRole("button", { name: questions[2].question })).toBeNull();
  expect(screen.queryByRole("button", { name: questions[3].question })).toBeNull();
  route.navigate("/knowledge/sources?docs=synthetic-a");
  await waitFor(() => expect(screen.queryByRole("button", { name: questions[1].question })).toBeNull());
  await screen.findByRole("button", { name: questions[0].question });
  fireEvent.click(screen.getByRole("button", { name: questions[0].question }));
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith(
      "answer",
      {
        question: questions[0].question,
        doc_ids: [source.doc_id],
      },
      expect.any(Object),
    ),
  );
  expect(mocks.call.mock.calls.filter(([tool]) => tool === "suggestions")).toHaveLength(2);
});
it("shows a loading state and hides the section when the tool returns none", async () => {
  let finish!: (reply: { questions: typeof questions }) => void;
  const base = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation((tool: string, ...args: unknown[]) =>
    tool === "suggestions"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : base(tool, ...args),
  );
  mount();
  await screen.findByText("Loading sample questions…");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await act(async () => finish({ questions: [] }));
  expect(screen.queryByRole("heading", { name: "Questions to try" })).toBeNull();
  expect(screen.queryByText("Loading sample questions…")).toBeNull();
});
it.each(["outside", "error"])("hides samples when unavailable: %s", async (mode) => {
  questions = [question("outside", "Overview", ["TEST-UNKNOWN"])];
  if (mode === "error") {
    const base = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((tool: string, ...args: unknown[]) =>
      tool === "suggestions" ? Promise.reject(new Error("Unavailable")) : base(tool, ...args),
    );
  }
  mount();
  await screen.findByText("1 source in scope");
  await waitFor(() => expect(screen.queryByText("Loading sample questions…")).toBeNull());
  expect(screen.queryByRole("heading", { name: "Questions to try" })).toBeNull();
});

const scopeDocuments = [source, { ...source, doc_id: "synthetic-b", source_id: "TEST-002" }];
const suggestionsCalls = () => mocks.call.mock.calls.filter(([tool]) => tool === "suggestions");
const tick = async (ms = 300) => act(async () => vi.advanceTimersByTimeAsync(ms));
const scopedView = (scope: string[]) => (
  <QuestionsToTry documents={scopeDocuments} scope={scope} visible onAsk={() => {}} />
);
it("uses a short all-scope key for ten thousand loaded documents and sends an empty input", async () => {
  vi.useFakeTimers();
  const docs = Array.from({ length: 10000 }, (_, i) => ({ ...source, doc_id: `d-${i}`, source_id: `S-${i}` }));
  const set = vi.spyOn(Map.prototype, "set");
  try {
    render(<QuestionsToTry documents={docs} scope={docs.map((d) => d.doc_id)} visible onAsk={() => {}} />);
    await tick();
    expect(suggestionsCalls()[0][1]).toEqual({});
    const key = set.mock.calls.find(([, value]) => value === questions)![0] as string;
    expect(key.length).toBeLessThan(32);
    expect(key).toMatch(/^all:10000:[0-9a-z]+$/);
  } finally {
    set.mockRestore();
  }
});
it("asks again for the whole library when a loaded document is replaced at the same count", async () => {
  vi.useFakeTimers();
  const replaced = [source, { ...source, doc_id: "synthetic-c", source_id: "TEST-003" }];
  const view = render(scopedView(scopeDocuments.map((d) => d.doc_id)));
  await tick();
  expect(suggestionsCalls()).toHaveLength(1);
  view.rerender(<QuestionsToTry documents={replaced} scope={replaced.map((d) => d.doc_id)} visible onAsk={() => {}} />);
  await tick();
  expect(suggestionsCalls()).toHaveLength(2);
  expect(suggestionsCalls()[1][1]).toEqual({});
});
it("debounces requests, aborts on a scope change and ignores late replies", async () => {
  vi.useFakeTimers();
  let finish!: (reply: { questions: typeof questions }) => void;
  mocks.call.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(scopedView([source.doc_id]));
  await tick(299);
  expect(suggestionsCalls()).toHaveLength(0);
  await tick(1);
  expect(suggestionsCalls()[0][1]).toEqual({ doc_ids: [source.doc_id] });
  const firstFinish = finish;
  const signal = suggestionsCalls()[0][2].signal as AbortSignal;
  view.rerender(scopedView(["synthetic-b"]));
  expect(signal.aborted).toBe(true);
  await tick(150);
  view.rerender(scopedView([source.doc_id, "synthetic-b"]));
  await tick(299);
  expect(suggestionsCalls()).toHaveLength(1);
  await tick(1);
  expect(suggestionsCalls()).toHaveLength(2);
  expect(suggestionsCalls()[1][1]).toEqual({});
  await act(async () => finish({ questions: [] }));
  await act(async () => firstFinish({ questions: [question("late")] }));
  expect(screen.queryByText("Synthetic question late?")).toBeNull();
});
it("omits doc_ids for all loaded documents, caches fifty scopes and reuses reordered scopes", async () => {
  vi.useFakeTimers();
  const docs = Array.from({ length: 52 }, (_, i) => ({ ...source, doc_id: `d-${i}`, source_id: `S-${i}` }));
  const show = (scope: string[]) => <QuestionsToTry documents={docs} scope={scope} visible onAsk={() => {}} />;
  const view = render(show(["d-0"]));
  await tick();
  view.rerender(show(["d-1"]));
  await tick();
  view.rerender(show(["d-0"]));
  await tick();
  expect(suggestionsCalls()).toHaveLength(2);
  view.rerender(show(docs.map((d) => d.doc_id)));
  await tick();
  expect(suggestionsCalls().at(-1)![1]).toEqual({});
  view.rerender(show(docs.map((d) => d.doc_id).reverse()));
  await tick();
  expect(suggestionsCalls()).toHaveLength(3);
  for (let i = 2; i < 52; i++) {
    view.rerender(show([`d-${i}`]));
    await tick();
  }
  view.rerender(show(["d-0"]));
  await tick();
  expect(suggestionsCalls()).toHaveLength(54);
  view.rerender(show([]));
  await tick();
  expect(suggestionsCalls()).toHaveLength(54);
});
