// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { knowledgeClient } from "@/lib/knowledge/client";
import {
  primeSourcePage,
  cachedSourceImage,
  cachedSourceIndex,
  resetKnowledgeCaches,
  cancelPrefetch,
} from "@/lib/knowledge/prefetch";
import { synthetic } from "./synthetic";
import { waitFor } from "@testing-library/react";
const create = vi.fn(() => `blob:synthetic-${Math.random()}`),
  revoke = vi.fn();
afterEach(() => {
  resetKnowledgeCaches("cleanup");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.querySelectorAll("[data-source-preload]").forEach((link) => link.remove());
});
it("warms a bounded native index and image, then revokes them on identity change", async () => {
  Object.defineProperty(URL, "createObjectURL", { value: create, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } })),
  );
  vi.spyOn(knowledgeClient, "call").mockResolvedValue(synthetic.readReply());
  resetKnowledgeCaches("reader-a");
  primeSourcePage("synthetic-a", "1", 1);
  await waitFor(() => expect(cachedSourceIndex("synthetic-a", "1", 1)).toBeTruthy());
  expect(cachedSourceImage("synthetic-a", "1", 1)).toMatch(/^blob:/);
  expect(cachedSourceImage("synthetic-a", "2", 1)).toBeNull();
  resetKnowledgeCaches("reader-b");
  expect(cachedSourceImage("synthetic-a", "1", 1)).toBeNull();
  expect(revoke).toHaveBeenCalled();
});
it("limits concurrent prefetch to four and retained preload links to eight", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  resetKnowledgeCaches("capacity");
  for (let i = 1; i <= 20; i++) primeSourcePage("synthetic-a", "1", i);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(document.querySelectorAll("[data-source-preload]").length).toBe(8);
  cancelPrefetch();
});
