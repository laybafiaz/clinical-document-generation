// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { NewDocumentForm } from "@/components/NewDocumentForm";
import { backend } from "@/lib/client/backend";
import { knowledgeClient } from "@/lib/knowledge/client";
import { synthetic } from "./synthetic";
import { renderRoute } from "./render";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("selects only loaded native sources and preserves document creation arguments", async () => {
  const documents: import("@/shared/knowledge/v2/types").ToolResponse<"documents"> = synthetic.documentsReply();
  documents.documents.push({ ...documents.documents[0], doc_id: "parked-a", title: "Parked source", status: "parked" });
  const fetch = vi.spyOn(globalThis, "fetch");
  const call = vi.spyOn(knowledgeClient, "call").mockResolvedValue(documents);
  vi.spyOn(backend, "documentSkills").mockResolvedValue([
    { id: "skill-a", name: "Synthetic skill", meta: "", status: "published", blocked: false },
  ]);
  const start = vi.spyOn(backend, "startDocument").mockRejectedValue(new Error("synthetic stop"));
  renderRoute(<NewDocumentForm />, "/docgen/new");
  const source = await screen.findByRole("checkbox", { name: /Synthetic source/ });
  expect(screen.queryByRole("checkbox", { name: /Parked source/ })).toBeNull();
  expect(screen.getByText("report · DEMO")).not.toBeNull();
  fireEvent.click(source);
  fireEvent.change(screen.getByLabelText("Document title"), { target: { value: "Synthetic document" } });
  await screen.findByRole("option", { name: "Synthetic skill" });
  fireEvent.change(screen.getByLabelText("Published skill"), { target: { value: "skill-a" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Document" }));
  await waitFor(() => expect(start).toHaveBeenCalledWith("skill-a", "Synthetic document", ["synthetic-a"]));
  expect(call).toHaveBeenCalledWith("documents", {});
  expect(fetch.mock.calls.some(([url]) => String(url).includes("/api/library/documents"))).toBe(false);
  expect((await screen.findByRole("alert")).textContent).toContain("synthetic stop");
});

it("shows native catalog failure while still loading published skills", async () => {
  vi.spyOn(knowledgeClient, "call").mockRejectedValue(new Error("synthetic catalog failure"));
  vi.spyOn(backend, "documentSkills").mockResolvedValue([
    { id: "skill-a", name: "Synthetic skill", meta: "", status: "published", blocked: false },
  ]);
  renderRoute(<NewDocumentForm />, "/docgen/new");
  expect((await screen.findByText(/synthetic catalog failure/)).textContent).toContain("could not be loaded");
  expect(await screen.findByRole("option", { name: "Synthetic skill" })).not.toBeNull();
});
