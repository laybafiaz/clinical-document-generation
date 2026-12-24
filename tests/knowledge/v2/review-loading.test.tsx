// @vitest-environment jsdom
import React, { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { ReviewView } from "@/components/knowledge/ReviewView";
import { synthetic } from "./synthetic";
import { renderRoute } from "./render";
const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/knowledge/client", async (original) => ({ ...(await original<object>()), knowledgeClient: { call } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { email: "reader@example.invalid" } }) }));
afterEach(cleanup);
it("requests reviews once on mount under effect replay and once per filter change", async () => {
  call
    .mockReset()
    .mockImplementation(async (tool: string) =>
      tool === "documents"
        ? synthetic.documentsReply()
        : tool === "version"
          ? synthetic.versionReply()
          : synthetic.reviewsReply(),
    );
  const route = renderRoute(
    <StrictMode>
      <KnowledgeProvider>
        <ReviewView />
      </KnowledgeProvider>
    </StrictMode>,
    "/knowledge/quality/review",
    true,
  );
  await screen.findByText("No flagged tables match this scope.");
  const reviews = () => call.mock.calls.filter(([tool]) => tool === "reviews");
  expect(reviews()).toHaveLength(1);
  fireEvent.change(screen.getByRole("combobox", { name: "Collection" }), { target: { value: "DEMO" } });
  await waitFor(() => expect(reviews()).toHaveLength(2));
  route.navigate("/knowledge/quality/review?collection=DEMO&dock=open");
  await waitFor(() => expect(screen.getByText("No flagged tables match this scope.")).toBeTruthy());
  expect(reviews()).toHaveLength(2);
});
