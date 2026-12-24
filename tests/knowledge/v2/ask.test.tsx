// @vitest-environment jsdom
import React from "react";
import { usePathname } from "next/navigation";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { SourceAskPanel } from "@/components/knowledge/SourceAskPanel";
import { KnowledgeError } from "@/lib/knowledge/client";
import { renderRoute } from "./render";
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  user: { email: "reader@example.invalid" } as { email: string } | null,
}));
vi.mock("@/lib/knowledge/client", async (original) => ({
  ...(await original<object>()),
  knowledgeClient: { call: mocks.call },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
beforeEach(() => {
  mocks.user = { email: "reader@example.invalid" };
  mocks.call
    .mockReset()
    .mockImplementation(async (tool: string) =>
      tool === "version"
        ? synthetic.versionReply()
        : tool === "documents"
          ? synthetic.documentsReply()
          : tool === "reviews"
            ? synthetic.reviewsReply()
            : tool === "read"
              ? synthetic.readReply()
              : tool === "answer"
                ? synthetic.answerReply()
                : synthetic.searchReply(),
    );
});
afterEach(cleanup);
function RoutedAsk() {
  const path = usePathname();
  return <SourceAskPanel key={path} />;
}
const mount = () =>
  renderRoute(
    <KnowledgeProvider>
      <RoutedAsk />
    </KnowledgeProvider>,
    "/knowledge/sources",
  );
async function send(text: string) {
  await screen.findByText("1 source in scope");
  fireEvent.change(screen.getByRole("textbox", { name: "Ask sources" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send source question" }));
}
import { expect, it } from "vitest";
import { verifiedNumberTokens } from "@/components/knowledge/AnswerText";
import { synthetic } from "./synthetic";
it("marks only numbers with accepted service checks", () => {
  const answer = synthetic.answerReply();
  expect(verifiedNumberTokens(answer)).toEqual([]);
  const citation = {
    n: 1,
    chunk_id: "chunk-a",
    doc_id: "synthetic-a",
    source_id: null,
    revision: null,
    section_id: null,
    table_id: null,
    page: 1,
    passage: "10 -20",
    ok: false,
    checks: [
      { token: "10", verdict: "printed" as const, found: true, reason: null },
      { token: "20", verdict: "lost_sign" as const, found: false, reason: "sign lost" },
    ],
  };
  expect(verifiedNumberTokens({ ...answer, citations: [citation] })).toEqual(["10"]);
});

it("refuses a figure-description citation before presenting an answer", async () => {
  const { assertPrintedCitations } = await import("@/lib/knowledge/citations");
  const answer = {
    ...synthetic.answerReply(),
    citations: [
      {
        n: 1,
        chunk_id: "chunk-a",
        doc_id: "synthetic-a",
        source_id: null,
        revision: null,
        section_id: null,
        table_id: null,
        page: 1,
        passage: "Synthetic navigation description",
        ok: true,
        checks: [],
      },
    ],
  };
  const call = async () => ({
    ...synthetic.readReply(),
    chunks: [{ ...synthetic.readReply().chunks[0], kind: "figure" as const }],
  });
  await expect(assertPrintedCitations(answer, ["synthetic-a"], { call } as never)).rejects.toThrow("printed");
});

it("sends follow-up conversation IDs and keeps turns across source navigation", async () => {
  const route = mount();
  await send("First question");
  await screen.findByText("Also searched");
  route.navigate("/knowledge/sources/synthetic-a?page=2");
  expect(screen.getByText("First question")).toBeTruthy();
  await send("Follow-up question");
  await waitFor(() => expect(mocks.call.mock.calls.filter(([t]) => t === "answer")).toHaveLength(2));
  const requests = mocks.call.mock.calls.filter(([t]) => t === "answer").map(([, input]) => input);
  expect(requests[0]).toEqual({ question: "First question", doc_ids: ["synthetic-a"] });
  expect(requests[1]).toEqual({
    question: "Follow-up question",
    doc_ids: ["synthetic-a"],
    conversation_id: "synthetic-a",
  });
});
it("persists a pending turn across navigation and completes it in the same thread", async () => {
  let resolve!: (reply: ReturnType<typeof synthetic.answerReply>) => void;
  let signal!: AbortSignal;
  mocks.call.mockImplementation((tool: string, _input: unknown, options: { signal: AbortSignal }) =>
    tool === "answer"
      ? new Promise((done) => {
          resolve = done;
          signal = options.signal;
        })
      : Promise.resolve(
          tool === "version"
            ? synthetic.versionReply()
            : tool === "documents"
              ? synthetic.documentsReply()
              : synthetic.reviewsReply(),
        ),
  );
  const route = mount();
  await send("Pending question");
  route.navigate("/knowledge/sources/synthetic-a?page=2");
  expect(screen.getByText("Pending question")).toBeTruthy();
  expect(screen.getByText("Reading sources…")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send source question" }) as HTMLButtonElement).disabled).toBe(true);
  expect(signal.aborted).toBe(false);
  await act(async () => resolve(synthetic.answerReply()));
  await screen.findByText("Also searched");
  expect(screen.queryByText("Reading sources…")).toBeNull();
});
it.each(["reset", "sign-out"])("cancels pending answers and discards late turns on %s", async (action) => {
  let resolve!: (reply: ReturnType<typeof synthetic.answerReply>) => void;
  let signal!: AbortSignal;
  mocks.call.mockImplementation((tool: string, _input: unknown, options: { signal: AbortSignal }) =>
    tool === "answer"
      ? new Promise((done) => {
          resolve = done;
          signal = options.signal;
        })
      : Promise.resolve(
          tool === "version"
            ? synthetic.versionReply()
            : tool === "documents"
              ? synthetic.documentsReply()
              : synthetic.reviewsReply(),
        ),
  );
  const route = mount();
  await send("Discarded question");
  if (action === "reset") fireEvent.click(screen.getByText("New conversation"));
  else {
    mocks.user = null;
    route.navigate("/knowledge/sources?find=after");
  }
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText("Discarded question")).toBeNull();
  await act(async () => resolve(synthetic.answerReply()));
  expect(screen.queryByText("Also searched")).toBeNull();
  expect(screen.queryByText("Reading sources…")).toBeNull();
  if (action === "reset") {
    mocks.call.mockImplementation(async (tool: string) =>
      tool === "answer" ? synthetic.answerReply() : synthetic.readReply(),
    );
    await send("Fresh question");
    await screen.findByText("Also searched");
    expect(mocks.call.mock.calls.filter(([t]) => t === "answer").at(-1)?.[1]).not.toHaveProperty("conversation_id");
  }
});
it("falls back to printed excerpts using the identical captured question and scope during an outage", async () => {
  let reject!: (error: Error) => void;
  mocks.call.mockImplementation((tool: string) =>
    tool === "answer"
      ? new Promise((_resolve, fail) => {
          reject = fail;
        })
      : Promise.resolve(
          tool === "version"
            ? synthetic.versionReply()
            : tool === "documents"
              ? synthetic.documentsReply()
              : tool === "reviews"
                ? synthetic.reviewsReply()
                : synthetic.searchReply(),
        ),
  );
  const route = mount();
  await send("Scoped outage question");
  route.navigate("/knowledge/sources?docs=");
  await act(async () => reject(new KnowledgeError(503, "unavailable")));
  await screen.findByText("Source excerpts; answer unavailable");
  const answer = mocks.call.mock.calls.find(([t]) => t === "answer")![1];
  const fallback = mocks.call.mock.calls.find(([t]) => t === "search")![1];
  expect(fallback).toEqual({
    query: answer.question,
    doc_ids: answer.doc_ids,
    k: 6,
    mode: "hybrid",
    kinds: ["section", "table"],
  });
  expect(screen.getByRole("link", { name: /Samples were measured/ }).getAttribute("href")).toContain(
    "passage=Samples+were+measured.",
  );
});

it("shows loading scope until the catalog is known", async () => {
  let resolve!: (reply: ReturnType<typeof synthetic.documentsReply>) => void;
  mocks.call.mockImplementation(async (tool: string) =>
    tool === "documents"
      ? new Promise((done) => {
          resolve = done;
        })
      : tool === "version"
        ? synthetic.versionReply()
        : synthetic.reviewsReply(),
  );
  mount();
  expect(screen.getByRole("button", { name: "Loading sources…" })).toBeTruthy();
  expect(screen.queryByText("0 sources in scope")).toBeNull();
  expect(screen.queryByText(/No readable sources are in scope/)).toBeNull();
  await act(async () => resolve(synthetic.documentsReply()));
  await screen.findByText("1 source in scope");
});
