// @vitest-environment jsdom
import React from "react";
import { renderRoute } from "./render";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { KnowledgeMenu } from "@/components/knowledge/KnowledgeMenu";
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ canAccess: (area: string) => area !== "knowledge-benchmarks" }),
}));
afterEach(cleanup);
import { expect, it } from "vitest";
import { canPage } from "@/server/auth/rbac";
import { canKnowledgeRoute } from "@/lib/rbac";
import { crumbs } from "@/components/AppTopbar";
it("permits Sources and Review for all signed-in personas and reserves Benchmarks", () => {
  for (const p of ["administrator", "business-admin", "document-creator", "skills-creator"]) {
    expect(canPage(p, "knowledge")).toBe(true);
    expect(canPage(p, "knowledge-review")).toBe(true);
    expect(canPage(p, "knowledge-benchmarks")).toBe(p === "administrator");
  }
  expect(canKnowledgeRoute(["knowledge"], "/knowledge/quality/benchmarks")).toBe(false);
});
it("names native sources with one breadcrumb", () =>
  expect(crumbs("/knowledge/sources/synthetic-a", "document-creator", "Synthetic source").map((c) => c.label)).toEqual([
    "Home",
    "Knowledge",
    "Sources",
    "Synthetic source",
  ]));

it("mounts an expanded menu with the current route and permitted children", () => {
  renderRoute(<KnowledgeMenu collapsed={false} />, "/knowledge/sources");
  expect(screen.getByRole("menuitem", { name: "Sources" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("menuitem", { name: "Review" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Benchmarks" })).toBeNull();
  expect(screen.getByRole("button", { name: "Knowledge" }).getAttribute("aria-expanded")).toBe("true");
});
it("opens the collapsed menu, navigates with keys, and returns focus after dismissal", () => {
  const route = renderRoute(<KnowledgeMenu collapsed />, "/knowledge/sources");
  const trigger = screen.getByRole("button", { name: "Knowledge" });
  expect(screen.queryByRole("menu")).toBeNull();
  trigger.focus();
  fireEvent.click(trigger);
  const first = screen.getByRole("menuitem", { name: "Sources" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toContain("Standards");
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Review" }));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Review" }));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  const review = screen.getByRole("menuitem", { name: "Review" });
  review.addEventListener("click", (event) => event.preventDefault(), { once: true });
  fireEvent.click(review);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  act(() => route.router.back());
});
